// Multi-LINE OA Integration Service
// Handles credential decryption, health verification, inbound webhook events, media-to-R2 sync,
// Smart Reply (Reply-first -> Push fallback), contact capture form cards, follower sync, and broadcast/multicast.

import type {
  ChatMessage,
  LineBroadcastBlock,
  LineBroadcastMode,
  LineChannelPublic,
  LineDeliveryMethod,
  Room,
} from '../src/shared/types.ts';
import { getEffectiveWelcomeBlocks } from '../src/shared/types.ts';
import {
  claimRoomReplyToken,
  createLineBroadcastRecord,
  findOrOpenLineRoom,
  getExistingLineCustomerMeta,
  getLineChannelPublicById,
  getLineChannelRawById,
  getRoomById,
  getSiteSettings,
  hasExternalMessageInRoom,
  incrementLineReplySaved,
  listMulticastRecipientUserIds,
  markLineCustomerUnfollowed,
  saveMessage,
  touchLineChannelWebhook,
  updateLineBroadcastRecord,
  updateLineChannelHealth,
  updateMessageLineDelivery,
  upsertLineCustomer,
  type LineChannelRawRow,
} from './db.ts';
import {
  broadcastMessage,
  clearStatelessTokenCache,
  downloadLineMessageContent,
  getBotInfo,
  getMessageQuota,
  getMessageQuotaConsumption,
  getUserProfile,
  getWebhookEndpoint,
  issueStatelessAccessToken,
  multicastMessage,
  pushMessage,
  replyMessage,
  setWebhookEndpoint,
  testWebhookEndpoint,
  type LineOutboundMessage,
} from './lineApi.ts';
import {
  decryptLineSecretWithFallbacks,
  getLineMasterSecret,
  getLineMasterSecrets,
  signLineFormToken,
} from './lineCrypto.ts';

const REPLY_TOKEN_SAFE_TTL_MS = 50_000; // 50s safe buffer inside LINE's ~60s reply window
const MULTICAST_CHUNK_SIZE = 500; // LINE API hard limit per multicast call
const MAX_MULTICAST_CHUNKS_PER_REQUEST = 40; // Guard against Worker timeout (40 * 500 = 20,000 recipients/request)
const LINE_PROFILE_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // Refresh LINE display name/avatar at most every 12 hours
export const LINE_CONTACT_FORM_MARKER = '[ส่งแบบฟอร์มขอชื่อ-นามสกุล และเบอร์ติดต่อกลับไปยัง LINE ลูกค้า]';

async function deriveDeterministicRetryUuid(seed: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`zzchat-line-retry:${seed}`));
  const b = new Uint8Array(buf).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b)
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface LineWebhookEvent {
  type: string;
  mode?: string;
  timestamp?: number;
  replyToken?: string;
  webhookEventId?: string;
  deliveryContext?: { isRedelivery?: boolean };
  source?: {
    type?: string;
    userId?: string;
    groupId?: string;
    roomId?: string;
  };
  message?: {
    id: string;
    type: string;
    text?: string;
    fileName?: string;
    fileSize?: number;
    duration?: number;
    packageId?: string;
    stickerId?: string;
    title?: string;
    address?: string;
    latitude?: number;
    longitude?: number;
  };
}

export interface LineChannelVerifyChecks {
  tokenOk: boolean;
  botInfoOk: boolean;
  webhookEndpointMatches: boolean;
  webhookActive: boolean;
  webhookTestOk: boolean | null;
  webhookTestDetail?: string;
  autoSetWebhookAttempted?: boolean;
  autoSetWebhookOk?: boolean;
  isLocalHttp?: boolean;
  quotaFetched: boolean;
}

export function resolvePublicOrigin(env: Env, channelRow?: Pick<LineChannelRawRow, 'public_origin'> | null, fallbackOrigin?: string): string {
  const e = env as unknown as Record<string, string | undefined>;
  const candidates = [e.PUBLIC_CHAT_ORIGIN, channelRow?.public_origin, fallbackOrigin];
  for (const raw of candidates) {
    const trimmed = (raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch {
      // ignore invalid URL
    }
  }
  return '';
}

function isPublicHttpsOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h.endsWith('.local')) return false;
    return true;
  } catch {
    return false;
  }
}

export async function decryptChannelSecret(env: Env, row: LineChannelRawRow): Promise<string | null> {
  if (!row.channel_secret_enc) return null;
  const { primary, fallbacks } = await getLineMasterSecrets(env.DB, env);
  return decryptLineSecretWithFallbacks(primary, fallbacks, row.channel_secret_enc);
}

export async function resolveChannelAccessToken(
  env: Env,
  row: LineChannelRawRow,
  forceRefresh = false
): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const { primary, fallbacks } = await getLineMasterSecrets(env.DB, env);
  if (row.auth_mode === 'long_lived') {
    if (!row.access_token_enc) {
      return { ok: false, error: 'ยังไม่ได้กรอก Channel Access Token' };
    }
    const token = await decryptLineSecretWithFallbacks(primary, fallbacks, row.access_token_enc);
    if (!token) {
      return { ok: false, error: 'ไม่สามารถถอดรหัส Channel Access Token ได้ กรุณากรอกและบันทึกใหม่' };
    }
    return { ok: true, token };
  }

  if (!row.channel_id || !row.channel_secret_enc) {
    return { ok: false, error: 'กรุณากรอก Channel ID และ Channel Secret ให้ครบถ้วน' };
  }
  const secret = await decryptLineSecretWithFallbacks(primary, fallbacks, row.channel_secret_enc);
  if (!secret) {
    return { ok: false, error: 'ไม่สามารถถอดรหัส Channel Secret ได้ กรุณากรอกและบันทึกใหม่' };
  }
  const issued = await issueStatelessAccessToken(row.channel_id, secret, row.id, forceRefresh);
  if (!issued.ok || !issued.data?.accessToken) {
    return { ok: false, error: issued.error || 'ไม่สามารถยืนยันตัวตนกับ LINE OAuth ได้' };
  }
  return { ok: true, token: issued.data.accessToken };
}

export async function verifyAndSyncLineChannel(
  env: Env,
  channelId: string,
  options?: { autoSetWebhook?: boolean; requestOrigin?: string }
): Promise<{
  ok: boolean;
  channel: LineChannelPublic | null;
  checks: LineChannelVerifyChecks;
  error?: string;
}> {
  const row = await getLineChannelRawById(env.DB, channelId);
  const emptyChecks: LineChannelVerifyChecks = {
    tokenOk: false,
    botInfoOk: false,
    webhookEndpointMatches: false,
    webhookActive: false,
    webhookTestOk: null,
    quotaFetched: false,
  };
  if (!row) {
    return { ok: false, channel: null, checks: emptyChecks, error: 'ไม่พบการเชื่อมต่อ LINE OA ที่ระบุ' };
  }

  const publicOrigin = resolvePublicOrigin(env, row, options?.requestOrigin);
  const expectedWebhookUrl = publicOrigin ? `${publicOrigin}/api/webhooks/line/${row.webhook_key}` : '';
  const isHttpsPublic = isPublicHttpsOrigin(publicOrigin);
  const now = Date.now();

  clearStatelessTokenCache(row.id);
  const tokenRes = await resolveChannelAccessToken(env, row, true);
  if (!tokenRes.ok) {
    await updateLineChannelHealth(env.DB, row.id, {
      lastVerifiedAt: now,
      lastError: tokenRes.error,
      webhookActive: false,
      webhookEndpointVerified: false,
    });
    return {
      ok: false,
      channel: await getLineChannelPublicById(env.DB, row.id, publicOrigin),
      checks: { ...emptyChecks, isLocalHttp: !isHttpsPublic },
      error: tokenRes.error,
    };
  }

  const token = tokenRes.token;
  const botRes = await getBotInfo(token);
  if (!botRes.ok || !botRes.data) {
    const errMsg = botRes.error || 'ไม่สามารถดึงข้อมูล LINE OA ได้ กรุณาตรวจสอบคีย์อีกครั้ง';
    await updateLineChannelHealth(env.DB, row.id, {
      lastVerifiedAt: now,
      lastError: errMsg,
      webhookActive: false,
      webhookEndpointVerified: false,
    });
    return {
      ok: false,
      channel: await getLineChannelPublicById(env.DB, row.id, publicOrigin),
      checks: { ...emptyChecks, tokenOk: true, isLocalHttp: !isHttpsPublic },
      error: errMsg,
    };
  }

  let autoSetAttempted = false;
  let autoSetOk = false;
  if (options?.autoSetWebhook && isHttpsPublic && expectedWebhookUrl) {
    autoSetAttempted = true;
    const setRes = await setWebhookEndpoint(token, expectedWebhookUrl);
    autoSetOk = setRes.ok;
  }

  const [epRes, quotaRes, consRes] = await Promise.all([
    getWebhookEndpoint(token),
    getMessageQuota(token),
    getMessageQuotaConsumption(token),
  ]);

  const currentEndpoint = (epRes.data?.endpoint || '').trim();
  const webhookActive = Boolean(epRes.ok && epRes.data?.active);
  const endpointMatches = Boolean(expectedWebhookUrl && currentEndpoint === expectedWebhookUrl);

  let webhookTestOk: boolean | null = null;
  let webhookTestDetail = '';
  if (isHttpsPublic && expectedWebhookUrl) {
    const testRes = await testWebhookEndpoint(token, expectedWebhookUrl);
    if (testRes.ok && testRes.data) {
      webhookTestOk = Boolean(testRes.data.success);
      webhookTestDetail = testRes.data.detail || testRes.data.reason || '';
    } else {
      webhookTestOk = false;
      webhookTestDetail = testRes.error || 'ทดสอบส่ง Webhook ไม่สำเร็จ';
    }
  }

  const webhookEndpointVerified = isHttpsPublic ? endpointMatches && webhookTestOk === true : endpointMatches;

  await updateLineChannelHealth(env.DB, row.id, {
    botUserId: botRes.data.userId || '',
    botBasicId: botRes.data.basicId || '',
    botDisplayName: botRes.data.displayName || '',
    botPictureUrl: botRes.data.pictureUrl || '',
    botChatMode: botRes.data.chatMode || '',
    botMarkAsReadMode: botRes.data.markAsReadMode || '',
    webhookActive,
    webhookEndpointVerified,
    webhookEndpointUrl: currentEndpoint,
    lastVerifiedAt: now,
    lastError: '',
    quotaType: quotaRes.ok ? String(quotaRes.data?.type || '') : undefined,
    quotaLimit:
      quotaRes.ok && quotaRes.data?.type === 'limited' && typeof quotaRes.data.value === 'number'
        ? quotaRes.data.value
        : quotaRes.ok && quotaRes.data?.type === 'none'
          ? null
          : undefined,
    quotaUsed:
      consRes.ok && typeof consRes.data?.totalUsage === 'number' ? consRes.data.totalUsage : undefined,
    quotaUpdatedAt: quotaRes.ok || consRes.ok ? now : undefined,
    autoFillNameIfEmpty: true,
  });

  const updatedChannel = await getLineChannelPublicById(env.DB, row.id, publicOrigin);
  return {
    ok: true,
    channel: updatedChannel,
    checks: {
      tokenOk: true,
      botInfoOk: true,
      webhookEndpointMatches: endpointMatches,
      webhookActive,
      webhookTestOk,
      webhookTestDetail: webhookTestDetail || undefined,
      autoSetWebhookAttempted: autoSetAttempted,
      autoSetWebhookOk: autoSetOk,
      isLocalHttp: !isHttpsPublic,
      quotaFetched: Boolean(quotaRes.ok || consRes.ok),
    },
  };
}

export async function refreshLineChannelQuota(
  env: Env,
  channelId: string,
  requestOrigin?: string
): Promise<{ ok: boolean; channel: LineChannelPublic | null; error?: string }> {
  const row = await getLineChannelRawById(env.DB, channelId);
  if (!row) return { ok: false, channel: null, error: 'ไม่พบช่องทาง LINE OA' };
  const publicOrigin = resolvePublicOrigin(env, row, requestOrigin);
  const tokenRes = await resolveChannelAccessToken(env, row);
  if (!tokenRes.ok) {
    return { ok: false, channel: await getLineChannelPublicById(env.DB, row.id, publicOrigin), error: tokenRes.error };
  }
  const [quotaRes, consRes] = await Promise.all([
    getMessageQuota(tokenRes.token),
    getMessageQuotaConsumption(tokenRes.token),
  ]);
  const now = Date.now();
  if (quotaRes.ok || consRes.ok) {
    await updateLineChannelHealth(env.DB, row.id, {
      quotaType: quotaRes.ok ? String(quotaRes.data?.type || '') : undefined,
      quotaLimit:
        quotaRes.ok && quotaRes.data?.type === 'limited' && typeof quotaRes.data.value === 'number'
          ? quotaRes.data.value
          : quotaRes.ok && quotaRes.data?.type === 'none'
            ? null
            : undefined,
      quotaUsed:
        consRes.ok && typeof consRes.data?.totalUsage === 'number' ? consRes.data.totalUsage : undefined,
      quotaUpdatedAt: now,
    });
  }
  return {
    ok: Boolean(quotaRes.ok || consRes.ok),
    channel: await getLineChannelPublicById(env.DB, row.id, publicOrigin),
    error: quotaRes.ok || consRes.ok ? undefined : quotaRes.error || consRes.error,
  };
}

function toAbsoluteUrl(url: string | null | undefined, publicOrigin: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('/uploads/') && publicOrigin) {
    return `${publicOrigin}${trimmed}`;
  }
  return null;
}

function formatBytesHuman(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildAttachmentFlexMessage(fileName: string, url: string, size?: number | null): LineOutboundMessage {
  const safeName = (fileName || 'ไฟล์แนบ').slice(0, 120);
  const sizeText = formatBytesHuman(size);
  return {
    type: 'flex',
    altText: `ไฟล์แนบ: ${safeName}`,
    contents: {
      type: 'bubble',
      size: 'kilo',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        contents: [
          {
            type: 'text',
            text: 'เอกสาร / ไฟล์แนบ',
            weight: 'bold',
            size: 'xs',
            color: '#64748B',
          },
          {
            type: 'text',
            text: safeName,
            weight: 'bold',
            size: 'sm',
            wrap: true,
            color: '#0F172A',
          },
          ...(sizeText
            ? [
                {
                  type: 'text',
                  text: `ขนาดไฟล์ ${sizeText}`,
                  size: 'xs',
                  color: '#64748B',
                },
              ]
            : []),
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            style: 'primary',
            height: 'sm',
            color: '#06C755',
            action: {
              type: 'uri',
              label: 'เปิด / ดาวน์โหลดไฟล์',
              uri: url,
            },
          },
        ],
      },
    },
  };
}

export function buildContactFormFlexMessage(
  siteName: string,
  formUrl: string,
  primaryColor = '#06C755'
): LineOutboundMessage {
  const safeColor = /^#[0-9a-fA-F]{6}$/.test(primaryColor) ? primaryColor : '#06C755';
  const safeBrand = (siteName || 'ZZChat').slice(0, 60);
  return {
    type: 'flex',
    altText: `กรุณากรอกชื่อ-นามสกุลและเบอร์ติดต่อกลับ (${safeBrand})`,
    contents: {
      type: 'bubble',
      size: 'kilo',
      body: {
        type: 'box',
        layout: 'vertical',
        spacing: 'md',
        contents: [
          {
            type: 'text',
            text: safeBrand,
            size: 'xs',
            weight: 'bold',
            color: safeColor,
          },
          {
            type: 'text',
            text: 'ขอทราบชื่อ-นามสกุล และเบอร์ติดต่อกลับ',
            weight: 'bold',
            size: 'md',
            wrap: true,
            color: '#0F172A',
          },
          {
            type: 'text',
            text: 'แตะปุ่มด้านล่างเพื่อกรอกข้อมูลสั้นๆ เพื่อให้เจ้าหน้าที่ดูแลและบันทึกประวัติให้คุณได้รวดเร็วขึ้นครับ',
            size: 'xs',
            wrap: true,
            color: '#475569',
          },
        ],
      },
      footer: {
        type: 'box',
        layout: 'vertical',
        contents: [
          {
            type: 'button',
            style: 'primary',
            height: 'sm',
            color: safeColor,
            action: {
              type: 'uri',
              label: 'กรอกชื่อ-นามสกุล และเบอร์โทร',
              uri: formUrl,
            },
          },
        ],
      },
    },
  };
}

export function buildLineOutboundFromChatMessage(
  message: Pick<ChatMessage, 'content' | 'imageUrl' | 'attachmentUrl' | 'attachmentName' | 'attachmentMime' | 'attachmentSize'>,
  publicOrigin: string
): { ok: true; messages: LineOutboundMessage[] } | { ok: false; error: string } {
  const out: LineOutboundMessage[] = [];
  const text = (message.content || '').trim();
  if (text) {
    out.push({ type: 'text', text: text.slice(0, 5000) });
  }

  if (message.imageUrl) {
    const absImg = toAbsoluteUrl(message.imageUrl, publicOrigin);
    if (!absImg || !absImg.startsWith('https://')) {
      return {
        ok: false,
        error: 'การส่งรูปภาพไปยัง LINE ต้องใช้งานบนโดเมน HTTPS จริง (เช่น staging.zzchat.xyz)',
      };
    }
    const lower = absImg.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png')) {
      out.push({ type: 'image', originalContentUrl: absImg, previewImageUrl: absImg });
    } else {
      // Fallback for WebP/GIF which LINE Image Message does not natively support
      out.push(buildAttachmentFlexMessage('รูปภาพ', absImg, null));
    }
  }

  if (message.attachmentUrl) {
    const absAtt = toAbsoluteUrl(message.attachmentUrl, publicOrigin);
    if (!absAtt || !absAtt.startsWith('https://')) {
      return {
        ok: false,
        error: 'การส่งไฟล์แนบไปยัง LINE ต้องใช้งานบนโดเมน HTTPS จริง',
      };
    }
    const mime = (message.attachmentMime || '').toLowerCase();
    if ((mime === 'audio/mp4' || mime === 'audio/x-m4a' || absAtt.toLowerCase().endsWith('.m4a'))) {
      out.push({ type: 'audio', originalContentUrl: absAtt, duration: 60_000 });
    } else {
      out.push(buildAttachmentFlexMessage(message.attachmentName || 'ไฟล์แนบ', absAtt, message.attachmentSize));
    }
  }

  if (out.length === 0) {
    return { ok: false, error: 'ไม่มีเนื้อหาข้อความสำหรับส่งไปยัง LINE' };
  }
  return { ok: true, messages: out.slice(0, 5) };
}

export function buildLineOutboundFromBlocks(
  blocks: LineBroadcastBlock[],
  publicOrigin: string
): { ok: true; messages: LineOutboundMessage[] } | { ok: false; error: string } {
  const out: LineOutboundMessage[] = [];
  for (const b of blocks.slice(0, 5)) {
    if (b.type === 'text' && b.content?.trim()) {
      out.push({ type: 'text', text: b.content.trim().slice(0, 5000) });
    } else if (b.type === 'image' && b.imageUrl) {
      const absImg = toAbsoluteUrl(b.imageUrl, publicOrigin);
      if (!absImg || !absImg.startsWith('https://')) {
        return {
          ok: false,
          error: 'LINE กำหนดให้รูปภาพบรอดแคสต์ต้องอยู่บนโดเมน HTTPS ที่เข้าถึงได้จากภายนอก',
        };
      }
      const cleanPath = absImg.split('?')[0].split('#')[0].toLowerCase();
      if (!cleanPath.endsWith('.jpg') && !cleanPath.endsWith('.jpeg') && !cleanPath.endsWith('.png')) {
        return {
          ok: false,
          error: 'LINE Broadcast รองรับเฉพาะรูปภาพนามสกุล .JPG หรือ .PNG เท่านั้น (ไม่รองรับ WebP/GIF) กรุณาอัปโหลดรูปใหม่อีกครั้ง',
        };
      }
      out.push({ type: 'image', originalContentUrl: absImg, previewImageUrl: absImg });
    }
  }
  if (out.length === 0) {
    return { ok: false, error: 'กรุณาเพิ่มข้อความหรือรูปภาพอย่างน้อย 1 รายการ' };
  }
  return { ok: true, messages: out.slice(0, 5) };
}

async function sendSmartToLineRoom(
  env: Env,
  channelRow: LineChannelRawRow,
  roomId: string,
  lineUserId: string,
  messages: LineOutboundMessage[],
  options?: { forcePush?: boolean; retryKey?: string }
): Promise<{ ok: boolean; method: LineDeliveryMethod; error?: string }> {
  const tokenRes = await resolveChannelAccessToken(env, channelRow);
  if (!tokenRes.ok) {
    return { ok: false, method: 'failed', error: tokenRes.error };
  }
  let accessToken = tokenRes.token;

  // 1. Smart Reply: atomically claim free replyToken first
  if (!options?.forcePush) {
    const claimedToken = await claimRoomReplyToken(env.DB, roomId, Date.now());
    if (claimedToken) {
      let rep = await replyMessage(accessToken, claimedToken, messages);
      if (!rep.ok && rep.status === 401 && channelRow.auth_mode === 'stateless') {
        const refreshed = await resolveChannelAccessToken(env, channelRow, true);
        if (refreshed.ok) {
          accessToken = refreshed.token;
          rep = await replyMessage(accessToken, claimedToken, messages);
        }
      }
      if (rep.ok) {
        await incrementLineReplySaved(env.DB, channelRow.id, Date.now());
        return { ok: true, method: 'reply' };
      }
      // If replyToken expired right at boundary, seamlessly fall back to Push API!
      if (!rep.invalidReplyToken) {
        return { ok: false, method: 'failed', error: rep.error || 'ส่งข้อความตอบกลับไม่สำเร็จ' };
      }
    }
  }

  // 2. Push API fallback (uses monthly quota, guarded by X-Line-Retry-Key)
  const retryKey = options?.retryKey || crypto.randomUUID();
  let push = await pushMessage(accessToken, lineUserId, messages, retryKey);
  if (!push.ok && push.status === 401 && channelRow.auth_mode === 'stateless') {
    const refreshed = await resolveChannelAccessToken(env, channelRow, true);
    if (refreshed.ok) {
      accessToken = refreshed.token;
      push = await pushMessage(accessToken, lineUserId, messages, retryKey);
    }
  }
  if (push.ok) {
    return { ok: true, method: 'push' };
  }
  return { ok: false, method: 'failed', error: push.error || 'ส่งข้อความผ่าน LINE Push API ไม่สำเร็จ' };
}

export async function deliverAdminMessageToLine(
  env: Env,
  room: Room,
  message: ChatMessage,
  options?: { requestOrigin?: string; forcePush?: boolean }
): Promise<{ delivered: boolean; message: ChatMessage; room: Room; error?: string }> {
  if (room.channelType !== 'line' || message.isInternal || message.senderType !== 'admin') {
    return { delivered: false, message, room };
  }
  const lineChannelId = room.lineChannelId;
  const lineUserId = room.customer?.lineUserId;
  if (!lineChannelId || !lineUserId) {
    const err = 'ไม่พบข้อมูลบัญชี LINE OA หรือ LINE User ID ของลูกค้า';
    const updated = (await updateMessageLineDelivery(env.DB, message.id, 'failed', err)) ?? message;
    return { delivered: false, message: updated, room, error: err };
  }

  const channelRow = await getLineChannelRawById(env.DB, lineChannelId);
  if (!channelRow || !channelRow.enabled) {
    const err = 'ช่องทาง LINE OA นี้ถูกปิดใช้งานหรือถูกลบการเชื่อมต่อแล้ว';
    const updated = (await updateMessageLineDelivery(env.DB, message.id, 'failed', err)) ?? message;
    return { delivered: false, message: updated, room, error: err };
  }

  const publicOrigin = resolvePublicOrigin(env, channelRow, options?.requestOrigin);
  let outboundMessages: LineOutboundMessage[];

  // If retrying a failed Contact Form Flex Card, rebuild the actual Flex Card instead of sending raw marker text
  if (message.content.trim() === LINE_CONTACT_FORM_MARKER && !message.imageUrl && !message.attachmentUrl) {
    if (!isPublicHttpsOrigin(publicOrigin)) {
      const err = 'การส่งการ์ดฟอร์มกรอกข้อมูลไปยัง LINE ต้องใช้งานบนโดเมน HTTPS จริง';
      const updated = (await updateMessageLineDelivery(env.DB, message.id, 'failed', err)) ?? message;
      return { delivered: false, message: updated, room, error: err };
    }
    const [master, settings] = await Promise.all([getLineMasterSecret(env.DB, env), getSiteSettings(env.DB)]);
    const token = await signLineFormToken(master, {
      customerId: room.customerId,
      roomId: room.id,
      channelId: channelRow.id,
    });
    const formUrl = `${publicOrigin}/line-form/${token}`;
    outboundMessages = [buildContactFormFlexMessage(settings.siteName, formUrl, settings.primaryColor)];
  } else {
    const built = buildLineOutboundFromChatMessage(message, publicOrigin);
    if (!built.ok) {
      const updated = (await updateMessageLineDelivery(env.DB, message.id, 'failed', built.error)) ?? message;
      return { delivered: false, message: updated, room, error: built.error };
    }
    outboundMessages = built.messages;
  }

  // Deterministic X-Line-Retry-Key per message ID prevents duplicate Push charges on rapid double-clicks
  const retryKey = await deriveDeterministicRetryUuid(message.id);
  const result = await sendSmartToLineRoom(env, channelRow, room.id, lineUserId, outboundMessages, {
    forcePush: options?.forcePush,
    retryKey,
  });
  const updatedMsg =
    (await updateMessageLineDelivery(env.DB, message.id, result.method, result.error ?? null)) ?? message;
  const refreshedRoom = (await getRoomById(env.DB, room.id)) ?? room;
  return {
    delivered: result.ok,
    message: updatedMsg,
    room: refreshedRoom,
    error: result.error,
  };
}

export async function sendLineContactFormToRoom(
  env: Env,
  room: Room,
  admin: { id: string; displayName: string },
  requestOrigin?: string
): Promise<
  | { ok: true; message: ChatMessage; room: Room }
  | { ok: false; error: string; message?: ChatMessage; room?: Room }
> {
  if (room.channelType !== 'line' || !room.lineChannelId || !room.customer?.lineUserId) {
    return { ok: false, error: 'ห้องแชตนี้ไม่ใช่ช่องทาง LINE OA' };
  }
  const channelRow = await getLineChannelRawById(env.DB, room.lineChannelId);
  if (!channelRow || !channelRow.enabled) {
    return { ok: false, error: 'ช่องทาง LINE OA นี้ถูกปิดใช้งานอยู่' };
  }
  const publicOrigin = resolvePublicOrigin(env, channelRow, requestOrigin);
  if (!isPublicHttpsOrigin(publicOrigin)) {
    return { ok: false, error: 'การส่งการ์ดฟอร์มกรอกข้อมูลไปยัง LINE ต้องใช้งานบนโดเมน HTTPS จริง' };
  }

  const [master, settings] = await Promise.all([getLineMasterSecret(env.DB, env), getSiteSettings(env.DB)]);
  const token = await signLineFormToken(master, {
    customerId: room.customerId,
    roomId: room.id,
    channelId: channelRow.id,
  });
  const formUrl = `${publicOrigin}/line-form/${token}`;
  const flex = buildContactFormFlexMessage(settings.siteName, formUrl, settings.primaryColor);

  const sendRes = await sendSmartToLineRoom(env, channelRow, room.id, room.customer.lineUserId, [flex]);
  const saved = await saveMessage(env.DB, {
    roomId: room.id,
    customerId: room.customerId,
    senderType: 'admin',
    senderId: admin.id,
    senderName: admin.displayName,
    content: LINE_CONTACT_FORM_MARKER,
    channelType: 'line',
    lineDeliveryMethod: sendRes.method,
    lineDeliveryError: sendRes.error ?? null,
  });

  if (!sendRes.ok) {
    return {
      ok: false,
      error: sendRes.error || 'ส่งการ์ดแบบฟอร์มไม่สำเร็จ',
      message: saved.message,
      room: saved.room,
    };
  }
  return { ok: true, message: saved.message, room: saved.room };
}

const LINE_CONTENT_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/mpeg': '.mp3',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/wav': '.wav',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'application/zip': '.zip',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
};

function sanitizeInboundFileExt(contentType: string, fileName?: string, msgType?: string): { ext: string; mime: string; isImage: boolean } {
  const mime = (contentType || '').toLowerCase();
  if (LINE_CONTENT_MIME_EXT[mime]) {
    const ext = LINE_CONTENT_MIME_EXT[mime];
    return { ext, mime: mime === 'image/jpg' ? 'image/jpeg' : mime, isImage: mime.startsWith('image/') };
  }
  if (fileName) {
    const dot = fileName.lastIndexOf('.');
    if (dot >= 0) {
      const candidateExt = fileName.slice(dot).toLowerCase();
      const matched = Object.entries(LINE_CONTENT_MIME_EXT).find(([, e]) => e === candidateExt);
      if (matched) {
        return { ext: matched[1], mime: matched[0], isImage: matched[0].startsWith('image/') };
      }
    }
  }
  if (msgType === 'image') return { ext: '.jpg', mime: 'image/jpeg', isImage: true };
  if (msgType === 'video') return { ext: '.mp4', mime: 'video/mp4', isImage: false };
  if (msgType === 'audio') return { ext: '.m4a', mime: 'audio/mp4', isImage: false };
  return { ext: '.bin', mime: 'application/octet-stream', isImage: false };
}

export interface LineWebhookHubNotifier {
  onMessageCreated: (message: ChatMessage, room: Room, newQueuedRoomId?: string) => Promise<void>;
}

export async function processLineWebhookEvents(
  env: Env,
  channelRow: LineChannelRawRow,
  events: LineWebhookEvent[],
  requestOrigin: string,
  notifier: LineWebhookHubNotifier
): Promise<{ processed: number; shouldNotifyChannels: boolean }> {
  const now = Date.now();
  const webhookWasInactive = !channelRow.webhook_active || !channelRow.webhook_endpoint_verified;
  if (!channelRow.enabled) {
    return { processed: 0, shouldNotifyChannels: false };
  }
  await touchLineChannelWebhook(env.DB, channelRow.id, now, false);
  if (events.length === 0) {
    return { processed: 0, shouldNotifyChannels: webhookWasInactive };
  }

  const publicOrigin = resolvePublicOrigin(env, channelRow, requestOrigin);
  const tokenRes = await resolveChannelAccessToken(env, channelRow);
  let accessToken = tokenRes.ok ? tokenRes.token : '';
  let processed = 0;
  let shouldNotifyChannels = webhookWasInactive;

  const fetchProfileWithRefresh = async (userId: string) => {
    if (!accessToken) return null;
    let prof = await getUserProfile(accessToken, userId);
    if (!prof.ok && prof.status === 401 && channelRow.auth_mode === 'stateless') {
      const refreshed = await resolveChannelAccessToken(env, channelRow, true);
      if (refreshed.ok) {
        accessToken = refreshed.token;
        prof = await getUserProfile(accessToken, userId);
      }
    }
    return prof.ok && prof.data ? prof.data : null;
  };

  for (const ev of events) {
    const userId = ev.source?.userId;
    if (!userId || ev.source?.type !== 'user') continue;
    const eventTs = typeof ev.timestamp === 'number' && ev.timestamp > 0 ? ev.timestamp : Date.now();

    if (ev.type === 'unfollow') {
      await markLineCustomerUnfollowed(env.DB, channelRow.id, userId, eventTs);
      shouldNotifyChannels = true;
      processed++;
      continue;
    }

    if (ev.type === 'follow') {
      let displayName = '';
      let pictureUrl: string | null = null;
      let profileSyncedAt: number | null | undefined = undefined;
      const profData = await fetchProfileWithRefresh(userId);
      if (profData) {
        displayName = profData.displayName || '';
        pictureUrl = profData.pictureUrl || null;
        profileSyncedAt = Date.now();
      }
      await upsertLineCustomer(env.DB, {
        lineChannelId: channelRow.id,
        lineUserId: userId,
        displayName,
        avatarUrl: pictureUrl,
        followStatus: 'following',
        profileSyncedAt,
        now: eventTs,
      });
      shouldNotifyChannels = true;

      // Optionally send ZZChat welcome blocks via free Reply API on follow
      if (channelRow.welcome_on_follow && ev.replyToken && accessToken) {
        const settings = await getSiteSettings(env.DB);
        if (settings.welcomeEnabled) {
          const blocks = getEffectiveWelcomeBlocks(settings);
          const built = buildLineOutboundFromBlocks(blocks, publicOrigin);
          if (built.ok) {
            let rep = await replyMessage(accessToken, ev.replyToken, built.messages);
            if (!rep.ok && rep.status === 401 && channelRow.auth_mode === 'stateless') {
              const refreshed = await resolveChannelAccessToken(env, channelRow, true);
              if (refreshed.ok) {
                accessToken = refreshed.token;
                rep = await replyMessage(accessToken, ev.replyToken, built.messages);
              }
            }
            if (rep.ok) {
              await incrementLineReplySaved(env.DB, channelRow.id, Date.now());
            }
          }
        }
      }
      processed++;
      continue;
    }

    if (ev.type === 'message' && ev.message) {
      const m = ev.message;
      // Only fetch LINE profile when customer is new, has no display name, or cache expired (>12h)
      const existingMeta = await getExistingLineCustomerMeta(env.DB, channelRow.id, userId);
      const needsProfileFetch =
        !existingMeta ||
        !existingMeta.lineDisplayName ||
        !existingMeta.profileSyncedAt ||
        Date.now() - existingMeta.profileSyncedAt > LINE_PROFILE_CACHE_TTL_MS;

      let displayName = '';
      let pictureUrl: string | null = null;
      let profileSyncedAt: number | null | undefined = undefined;
      if (needsProfileFetch) {
        const profData = await fetchProfileWithRefresh(userId);
        if (profData) {
          displayName = profData.displayName || '';
          pictureUrl = profData.pictureUrl || null;
          profileSyncedAt = Date.now();
        }
      }

      const cust = await upsertLineCustomer(env.DB, {
        lineChannelId: channelRow.id,
        lineUserId: userId,
        displayName,
        avatarUrl: pictureUrl,
        followStatus: 'following',
        profileSyncedAt,
        now: eventTs,
      });

      const replyExpiresAt = ev.replyToken ? Date.now() + REPLY_TOKEN_SAFE_TTL_MS : null;
      const initialPreview =
        m.type === 'text'
          ? m.text || ''
          : m.type === 'image'
            ? '[ส่งรูปภาพ]'
            : m.type === 'sticker'
              ? '[ส่งสติกเกอร์]'
              : m.type === 'audio'
                ? '[ข้อความเสียง]'
                : m.type === 'video'
                  ? '[วิดีโอ]'
                  : m.type === 'file'
                    ? `[ไฟล์: ${m.fileName || 'เอกสาร'}]`
                    : '[ข้อความจาก LINE]';

      const roomInfo = await findOrOpenLineRoom(env.DB, {
        customerId: cust.customerId,
        lineChannelId: channelRow.id,
        defaultCategoryId: channelRow.default_category_id || 'cat_general',
        replyToken: ev.replyToken ?? null,
        replyTokenExpiresAt: replyExpiresAt,
        previewText: initialPreview,
        now: eventTs,
      });

      // Deduplicate BEFORE downloading LINE media & writing to R2 (prevents orphan R2 objects on redelivery)
      if (m.id && (await hasExternalMessageInRoom(env.DB, roomInfo.roomId, m.id))) {
        processed++;
        continue;
      }

      let content = '';
      let imageUrl: string | null = null;
      let attachmentUrl: string | null = null;
      let attachmentName: string | null = null;
      let attachmentMime: string | null = null;
      let attachmentSize: number | null = null;
      let allowExternalImageUrl = false;

      if (m.type === 'text') {
        content = m.text || '';
      } else if (m.type === 'sticker' && m.stickerId) {
        content = '[ส่งสติกเกอร์]';
        imageUrl = `https://stickershop.line-scdn.net/stickershop/v1/sticker/${encodeURIComponent(m.stickerId)}/android/sticker.png`;
        allowExternalImageUrl = true;
      } else if (m.type === 'location') {
        const parts = [m.title, m.address].filter(Boolean).join(' — ');
        const mapLink =
          typeof m.latitude === 'number' && typeof m.longitude === 'number'
            ? `https://maps.google.com/?q=${m.latitude},${m.longitude}`
            : '';
        content = `[ตำแหน่งที่ตั้ง] ${parts || 'แชร์พิกัด'}${mapLink ? `\n${mapLink}` : ''}`;
      } else if (m.type === 'image' || m.type === 'video' || m.type === 'audio' || m.type === 'file') {
        if (accessToken) {
          let dl = await downloadLineMessageContent(accessToken, m.id);
          if (!dl.ok && dl.status === 401 && channelRow.auth_mode === 'stateless') {
            const refreshed = await resolveChannelAccessToken(env, channelRow, true);
            if (refreshed.ok) {
              accessToken = refreshed.token;
              dl = await downloadLineMessageContent(accessToken, m.id);
            }
          }
          if (dl.ok) {
            const info = sanitizeInboundFileExt(dl.contentType, m.fileName, m.type);
            if (info.ext !== '.bin') {
              const key = `line/${crypto.randomUUID()}${info.ext}`;
              await env.UPLOADS.put(key, dl.data, {
                httpMetadata: { contentType: info.mime },
              });
              const r2Path = `/uploads/${key}`;
              if (info.isImage) {
                imageUrl = r2Path;
              } else {
                attachmentUrl = r2Path;
                attachmentName =
                  (m.fileName || (m.type === 'audio' ? 'ข้อความเสียงจาก LINE.m4a' : m.type === 'video' ? 'วิดีโอจาก LINE.mp4' : `ไฟล์จาก LINE${info.ext}`)).slice(
                    0,
                    180
                  );
                attachmentMime = info.mime;
                attachmentSize = dl.data.byteLength;
              }
            } else {
              content = `[ส่งไฟล์: ${m.fileName || 'ไม่รองรับประเภทไฟล์นี้'}]`;
            }
          } else {
            content = `[ไม่สามารถโหลดสื่อจาก LINE: ${dl.error}]`;
          }
        } else {
          content = `[ส่ง${m.type === 'image' ? 'รูปภาพ' : m.type === 'video' ? 'วิดีโอ' : m.type === 'audio' ? 'ข้อความเสียง' : 'ไฟล์'}]`;
        }
      } else {
        content = `[ข้อความประเภท ${m.type} จาก LINE]`;
      }

      const saved = await saveMessage(env.DB, {
        roomId: roomInfo.roomId,
        customerId: cust.customerId,
        senderType: 'customer',
        senderId: cust.customerId,
        senderName: cust.displayName,
        content,
        imageUrl,
        attachmentUrl,
        attachmentName,
        attachmentMime,
        attachmentSize,
        channelType: 'line',
        externalMessageId: m.id,
        allowExternalImageUrl,
      });

      if (saved.created) {
        // Composite DO RPC when opening a new room (saves 1 DO RPC per new LINE room)
        await notifier.onMessageCreated(saved.message, saved.room, roomInfo.isNewRoom ? roomInfo.roomId : undefined);

        // Send free outside-business-hours auto-reply once when opening a new room after hours
        if (
          roomInfo.isNewRoom &&
          !roomInfo.isOpenBusinessHours &&
          channelRow.send_offline_auto_reply &&
          roomInfo.offlineMessage &&
          accessToken
        ) {
          const claimed = await claimRoomReplyToken(env.DB, roomInfo.roomId, Date.now());
          if (claimed) {
            let rep = await replyMessage(accessToken, claimed, [{ type: 'text', text: roomInfo.offlineMessage }]);
            if (!rep.ok && rep.status === 401 && channelRow.auth_mode === 'stateless') {
              const refreshed = await resolveChannelAccessToken(env, channelRow, true);
              if (refreshed.ok) {
                accessToken = refreshed.token;
                rep = await replyMessage(accessToken, claimed, [{ type: 'text', text: roomInfo.offlineMessage }]);
              }
            }
            if (rep.ok) {
              await incrementLineReplySaved(env.DB, channelRow.id, Date.now());
              const awaySaved = await saveMessage(env.DB, {
                roomId: roomInfo.roomId,
                customerId: cust.customerId,
                senderType: 'admin',
                senderId: null,
                senderName: `${channelRow.name || channelRow.bot_display_name || 'LINE OA'} (นอกเวลาทำการ)`,
                content: roomInfo.offlineMessage,
                channelType: 'line',
                lineDeliveryMethod: 'reply',
                preserveUnread: true,
                preservePreview: true,
              });
              await notifier.onMessageCreated(awaySaved.message, awaySaved.room);
            }
          }
        }
      }
      processed++;
    }
  }

  return { processed, shouldNotifyChannels };
}

export async function executeLineBroadcast(
  env: Env,
  params: {
    lineChannelId: string;
    mode: LineBroadcastMode;
    targetTagIds: string[];
    blocks: LineBroadcastBlock[];
    adminId: string;
    requestOrigin?: string;
  }
): Promise<{
  ok: boolean;
  broadcastId?: string;
  sentRecipients: number;
  failedChunks: number;
  error?: string;
}> {
  const row = await getLineChannelRawById(env.DB, params.lineChannelId);
  if (!row || !row.enabled) {
    return { ok: false, sentRecipients: 0, failedChunks: 0, error: 'ช่องทาง LINE OA นี้ไม่ได้เปิดใช้งานอยู่' };
  }
  const publicOrigin = resolvePublicOrigin(env, row, params.requestOrigin);
  const built = buildLineOutboundFromBlocks(params.blocks, publicOrigin);
  if (!built.ok) {
    return { ok: false, sentRecipients: 0, failedChunks: 0, error: built.error };
  }
  const tokenRes = await resolveChannelAccessToken(env, row);
  if (!tokenRes.ok) {
    return { ok: false, sentRecipients: 0, failedChunks: 0, error: tokenRes.error };
  }

  let accessToken = tokenRes.token;
  const retryKey = crypto.randomUUID();

  if (params.mode === 'broadcast') {
    const broadcastId = await createLineBroadcastRecord(env.DB, {
      lineChannelId: row.id,
      mode: 'broadcast',
      targetTagIds: [],
      messages: params.blocks,
      estimatedRecipients: 0,
      retryKey,
      createdByAdminId: params.adminId,
    });
    try {
      let res = await broadcastMessage(accessToken, built.messages, retryKey);
      if (!res.ok && res.status === 401 && row.auth_mode === 'stateless') {
        const refreshed = await resolveChannelAccessToken(env, row, true);
        if (refreshed.ok) {
          accessToken = refreshed.token;
          res = await broadcastMessage(accessToken, built.messages, retryKey);
        }
      }
      if (!res.ok) {
        await updateLineBroadcastRecord(env.DB, broadcastId, {
          sentRecipients: 0,
          failedChunks: 1,
          status: 'failed',
          errorMessage: res.error || 'ส่ง Broadcast ไม่สำเร็จ',
        });
        return { ok: false, broadcastId, sentRecipients: 0, failedChunks: 1, error: res.error };
      }
      await updateLineBroadcastRecord(env.DB, broadcastId, {
        sentRecipients: 0,
        failedChunks: 0,
        status: 'completed',
        errorMessage: '',
      });
      await refreshLineChannelQuota(env, row.id, params.requestOrigin).catch(() => {});
      return { ok: true, broadcastId, sentRecipients: 0, failedChunks: 0 };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างส่ง Broadcast';
      await updateLineBroadcastRecord(env.DB, broadcastId, {
        sentRecipients: 0,
        failedChunks: 1,
        status: 'failed',
        errorMessage: errMsg,
      }).catch(() => {});
      return { ok: false, broadcastId, sentRecipients: 0, failedChunks: 1, error: errMsg };
    }
  }

  // Multicast mode: query recipients scoped to this LINE OA + optional tags, auto-chunk by 500
  const recipients = await listMulticastRecipientUserIds(env.DB, row.id, params.targetTagIds);
  if (recipients.length === 0) {
    return {
      ok: false,
      sentRecipients: 0,
      failedChunks: 0,
      error: 'ไม่พบลูกค้า LINE OA ที่ตรงตามเงื่อนไขแท็กที่เลือก',
    };
  }

  const broadcastId = await createLineBroadcastRecord(env.DB, {
    lineChannelId: row.id,
    mode: 'multicast',
    targetTagIds: params.targetTagIds,
    messages: params.blocks,
    estimatedRecipients: recipients.length,
    retryKey,
    createdByAdminId: params.adminId,
  });

  let sentRecipients = 0;
  let failedChunks = 0;
  let lastError = '';
  let finalized = false;

  try {
    let chunkIdx = 0;
    for (let i = 0; i < recipients.length; i += MULTICAST_CHUNK_SIZE) {
      if (chunkIdx >= MAX_MULTICAST_CHUNKS_PER_REQUEST) {
        failedChunks += Math.ceil((recipients.length - i) / MULTICAST_CHUNK_SIZE);
        lastError = `ผู้รับเกินขีดจำกัดต่อรอบ (${MAX_MULTICAST_CHUNKS_PER_REQUEST * MULTICAST_CHUNK_SIZE} คน) กรุณาแบ่งแท็กเป็นกลุ่มย่อย`;
        break;
      }
      chunkIdx++;
      const chunk = recipients.slice(i, i + MULTICAST_CHUNK_SIZE);
      const chunkRetryKey = await deriveDeterministicRetryUuid(`${broadcastId}:chunk:${chunkIdx}`);
      let res = await multicastMessage(accessToken, chunk, built.messages, chunkRetryKey);
      if (!res.ok && res.status === 401 && row.auth_mode === 'stateless') {
        const refreshed = await resolveChannelAccessToken(env, row, true);
        if (refreshed.ok) {
          accessToken = refreshed.token;
          res = await multicastMessage(accessToken, chunk, built.messages, chunkRetryKey);
        }
      }
      if (res.ok) {
        sentRecipients += chunk.length;
      } else {
        failedChunks++;
        lastError = res.error || 'ส่ง Multicast บางรอบไม่สำเร็จ';
        if (res.quotaExceeded) break;
      }
    }

    const status =
      failedChunks === 0 ? 'completed' : sentRecipients > 0 ? 'partial_failed' : 'failed';
    await updateLineBroadcastRecord(env.DB, broadcastId, {
      sentRecipients,
      failedChunks,
      status,
      errorMessage: lastError,
    });
    finalized = true;
    await refreshLineChannelQuota(env, row.id, params.requestOrigin).catch(() => {});

    return {
      ok: sentRecipients > 0,
      broadcastId,
      sentRecipients,
      failedChunks,
      error: lastError || undefined,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'เกิดข้อผิดพลาดระหว่างส่ง Multicast';
    if (!finalized) {
      await updateLineBroadcastRecord(env.DB, broadcastId, {
        sentRecipients,
        failedChunks: Math.max(1, failedChunks),
        status: sentRecipients > 0 ? 'partial_failed' : 'failed',
        errorMessage: errMsg,
      }).catch(() => {});
    }
    return {
      ok: sentRecipients > 0,
      broadcastId,
      sentRecipients,
      failedChunks: Math.max(1, failedChunks),
      error: errMsg,
    };
  }
}

export async function sendTestLineBroadcast(
  env: Env,
  params: {
    lineChannelId: string;
    lineUserId: string;
    blocks: LineBroadcastBlock[];
    requestOrigin?: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  const row = await getLineChannelRawById(env.DB, params.lineChannelId);
  if (!row) return { ok: false, error: 'ไม่พบช่องทาง LINE OA' };
  const publicOrigin = resolvePublicOrigin(env, row, params.requestOrigin);
  const built = buildLineOutboundFromBlocks(params.blocks, publicOrigin);
  if (!built.ok) return { ok: false, error: built.error };
  const tokenRes = await resolveChannelAccessToken(env, row);
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };
  let accessToken = tokenRes.token;
  const retryKey = crypto.randomUUID();
  let res = await pushMessage(accessToken, params.lineUserId, built.messages, retryKey);
  if (!res.ok && res.status === 401 && row.auth_mode === 'stateless') {
    const refreshed = await resolveChannelAccessToken(env, row, true);
    if (refreshed.ok) {
      accessToken = refreshed.token;
      res = await pushMessage(accessToken, params.lineUserId, built.messages, retryKey);
    }
  }
  return { ok: res.ok, error: res.error };
}
