export type AdminStatus = 'online' | 'busy' | 'offline';
export type AccountRole = 'superadmin' | 'admin';
export type RoomStatus = 'queued' | 'active' | 'resolved';
export type SenderType = 'customer' | 'admin' | 'system';
export type ChannelType = 'web' | 'line';
export type LineAuthMode = 'stateless' | 'long_lived';
export type LineAccountType = 'unknown' | 'unverified' | 'verified';
export type LineFollowStatus = 'unknown' | 'following' | 'unfollowed';
export type LineConnectionStatus = 'connected' | 'action_needed' | 'error' | 'disabled' | 'unverified';
export type LineDeliveryMethod = 'reply' | 'push' | 'failed';
export type LineBroadcastMode = 'broadcast' | 'multicast';
export type LineBroadcastStatus = 'queued' | 'sending' | 'completed' | 'partial_failed' | 'failed';

export interface AdminPermissions {
  canViewAllCategories: boolean;
  canTransferChat: boolean;
  canManageTags: boolean;
  canManageCanned: boolean;
  canViewCustomers: boolean;
  canExportCustomers: boolean;
  canViewAnalytics: boolean;
  canAccessEmbedDemo: boolean;
  canManageCategories: boolean;
  canManageLineChannel: boolean;
  canSendLineBroadcast: boolean;
}

export const ALL_PERMISSIONS: AdminPermissions = {
  canViewAllCategories: true,
  canTransferChat: true,
  canManageTags: true,
  canManageCanned: true,
  canViewCustomers: true,
  canExportCustomers: true,
  canViewAnalytics: true,
  canAccessEmbedDemo: true,
  canManageCategories: true,
  canManageLineChannel: true,
  canSendLineBroadcast: true,
};

export const DEFAULT_ADMIN_PERMISSIONS: AdminPermissions = {
  canViewAllCategories: false,
  canTransferChat: true,
  canManageTags: true,
  canManageCanned: true,
  canViewCustomers: true,
  canExportCustomers: false,
  canViewAnalytics: false,
  canAccessEmbedDemo: false,
  canManageCategories: false,
  canManageLineChannel: false,
  canSendLineBroadcast: false,
};

export interface LineChannelPublic {
  id: string;
  name: string;
  badgeColor: string;
  enabled: boolean;
  authMode: LineAuthMode;
  channelId: string;
  hasChannelSecret: boolean;
  channelSecretHint: string;
  hasAccessToken: boolean;
  accessTokenHint: string;
  webhookKey: string;
  webhookUrl: string;
  defaultCategoryId: string;
  welcomeOnFollow: boolean;
  sendOfflineAutoReply: boolean;
  botUserId: string;
  botBasicId: string;
  botDisplayName: string;
  botPictureUrl: string;
  botChatMode: string;
  botMarkAsReadMode: string;
  accountType: LineAccountType;
  webhookActive: boolean;
  webhookEndpointVerified: boolean;
  webhookEndpointUrl: string;
  connectionStatus: LineConnectionStatus;
  lastVerifiedAt: number | null;
  lastWebhookAt: number | null;
  lastError: string;
  quotaType: string;
  quotaLimit: number | null;
  quotaUsed: number | null;
  quotaUpdatedAt: number | null;
  monthlyReplySavedCount: number;
  monthlyReplySavedYm: string;
  followerCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface LineBroadcastBlock {
  id: string;
  type: 'text' | 'image';
  content?: string;
  imageUrl?: string;
}

export interface LineBroadcastRecord {
  id: string;
  lineChannelId: string;
  lineChannelName: string;
  lineChannelColor: string;
  mode: LineBroadcastMode;
  targetTagIds: string[];
  messages: LineBroadcastBlock[];
  estimatedRecipients: number;
  sentRecipients: number;
  failedChunks: number;
  totalChunks?: number;
  completedChunks?: number;
  status: LineBroadcastStatus;
  errorMessage: string;
  createdByAdminId: string;
  createdByAdminName: string;
  createdAt: number;
  completedAt: number | null;
}

export interface Category {
  id: string;
  name: string;
  description: string;
  color: string;
  sortOrder: number;
  createdAt: number;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  createdAt: number;
}

export interface BusinessDaySchedule {
  day: number; // 0 = Sun .. 6 = Sat
  enabled: boolean;
  start: string; // HH:MM
  end: string; // HH:MM
}

export interface BusinessHoursConfig {
  enabled: boolean;
  timezoneOffsetMinutes: number; // e.g. 420 for UTC+7 (Bangkok)
  offlineMessage: string;
  schedule: BusinessDaySchedule[];
}

export const DEFAULT_BUSINESS_HOURS: BusinessHoursConfig = {
  enabled: false,
  timezoneOffsetMinutes: 420,
  offlineMessage:
    'ขณะนี้อยู่นอกเวลาทำการของทีมซัพพอร์ตครับ คุณสามารถฝากข้อความหรือเบอร์ติดต่อกลับไว้ในแชทนี้ได้เลย เจ้าหน้าที่จะรีบติดต่อกลับทันทีเมื่อเปิดทำการครับ',
  schedule: [
    { day: 0, enabled: false, start: '09:00', end: '18:00' },
    { day: 1, enabled: true, start: '09:00', end: '18:00' },
    { day: 2, enabled: true, start: '09:00', end: '18:00' },
    { day: 3, enabled: true, start: '09:00', end: '18:00' },
    { day: 4, enabled: true, start: '09:00', end: '18:00' },
    { day: 5, enabled: true, start: '09:00', end: '18:00' },
    { day: 6, enabled: true, start: '10:00', end: '16:00' },
  ],
};

export function isWithinBusinessHours(config: BusinessHoursConfig | undefined | null, nowMs = Date.now()): boolean {
  if (!config || !config.enabled) return true;
  const offsetMs = (Number.isFinite(config.timezoneOffsetMinutes) ? config.timezoneOffsetMinutes : 420) * 60_000;
  const shifted = new Date(nowMs + offsetMs);
  const day = shifted.getUTCDay();
  const minutesNow = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  const parseMin = (hhmm: string, fallback: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
    if (!m) return fallback;
    return Number(m[1]) * 60 + Number(m[2]);
  };
  const dayRule = config.schedule?.find((d) => d.day === day);
  if (dayRule && dayRule.enabled) {
    const startMin = parseMin(dayRule.start, 540);
    const endMin = parseMin(dayRule.end, 1080);
    if (endMin === startMin) {
      return true;
    } else if (endMin < startMin) {
      if (minutesNow >= startMin) return true;
    } else if (minutesNow >= startMin && minutesNow < endMin) {
      return true;
    }
  }
  // Check yesterday's overnight shift crossing midnight into today (e.g. Sat 22:00-02:00 while Sun is closed)
  const prevDay = (day + 6) % 7;
  const prevRule = config.schedule?.find((d) => d.day === prevDay);
  if (prevRule && prevRule.enabled) {
    const prevStartMin = parseMin(prevRule.start, 540);
    const prevEndMin = parseMin(prevRule.end, 1080);
    if (prevEndMin < prevStartMin && minutesNow < prevEndMin) {
      return true;
    }
  }
  return false;
}

export const MAX_WELCOME_BLOCKS = 5;

export interface WelcomeBlock {
  id: string;
  type: 'text' | 'image';
  content?: string;
  imageUrl?: string;
}

export interface SiteSettings {
  siteName: string;
  logoUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
  welcomeEnabled: boolean;
  welcomeMessage: string;
  welcomeImageUrl: string | null;
  welcomeImages: string[];
  welcomeBlocks?: WelcomeBlock[];
  businessHours: BusinessHoursConfig;
  slaWarningMinutes: number;
  slaBreachMinutes: number;
  autoAssignEnabled: boolean;
  updatedAt: number;
}

export function getEffectiveWelcomeBlocks(settings: Pick<SiteSettings, 'welcomeBlocks' | 'welcomeMessage' | 'welcomeImages' | 'welcomeImageUrl'>): WelcomeBlock[] {
  if (Array.isArray(settings.welcomeBlocks) && settings.welcomeBlocks.length > 0) {
    return settings.welcomeBlocks.slice(0, MAX_WELCOME_BLOCKS);
  }
  if (Array.isArray(settings.welcomeBlocks) && settings.welcomeBlocks.length === 0 && !settings.welcomeMessage.trim() && !(settings.welcomeImages?.length || settings.welcomeImageUrl)) {
    return [];
  }
  const out: WelcomeBlock[] = [];
  if (settings.welcomeMessage?.trim()) {
    out.push({ id: 'wb_legacy_text', type: 'text', content: settings.welcomeMessage.trim() });
  }
  const imgs = settings.welcomeImages?.length
    ? settings.welcomeImages
    : settings.welcomeImageUrl
      ? [settings.welcomeImageUrl]
      : [];
  for (let i = 0; i < imgs.length && out.length < MAX_WELCOME_BLOCKS; i++) {
    out.push({ id: `wb_legacy_img_${i}`, type: 'image', imageUrl: imgs[i] });
  }
  return out;
}

export const DEFAULT_SITE_SETTINGS: SiteSettings = {
  siteName: 'ZZChat',
  logoUrl: null,
  primaryColor: '#4F46E5',
  secondaryColor: '#4F46E5',
  welcomeEnabled: true,
  welcomeMessage:
    'สวัสดีครับ ยินดีต้อนรับสู่ทีมซัพพอร์ต สามารถพิมพ์คำถามหรือส่งรูปภาพเข้ามาได้เลยครับ เจ้าหน้าที่จะรีบดูแลให้ทันที',
  welcomeImageUrl: null,
  welcomeImages: [],
  welcomeBlocks: [
    {
      id: 'wb_default_1',
      type: 'text',
      content:
        'สวัสดีครับ ยินดีต้อนรับสู่ทีมซัพพอร์ต สามารถพิมพ์คำถามหรือส่งรูปภาพเข้ามาได้เลยครับ เจ้าหน้าที่จะรีบดูแลให้ทันที',
    },
  ],
  businessHours: DEFAULT_BUSINESS_HOURS,
  slaWarningMinutes: 2,
  slaBreachMinutes: 5,
  autoAssignEnabled: false,
  updatedAt: 0,
};

export interface Admin {
  id: string;
  username: string;
  name: string;
  displayName: string; // Customer-facing alias (ชื่อนามแฝง)
  role: string; // Job title (ตำแหน่ง)
  accountRole: AccountRole; // superadmin | admin
  status: AdminStatus;
  categoryIds: string[];
  permissions: AdminPermissions;
  hasPassword?: boolean;
  initials: string;
  avatarColor: string;
  createdAt: number;
}

export interface PublicAdminInfo {
  id: string;
  displayName: string;
  status: AdminStatus;
}

export interface Customer {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  phone: string;
  notes?: string;
  channelType?: ChannelType;
  lineChannelId?: string | null;
  lineChannelName?: string | null;
  lineChannelColor?: string | null;
  lineUserId?: string | null;
  lineDisplayName?: string;
  avatarUrl?: string | null;
  lineFollowStatus?: LineFollowStatus;
  profileNameVerified?: boolean;
  tags: Tag[];
  createdAt: number;
  lastSeenAt: number;
  totalRooms?: number;
}

export interface CustomerDirectoryItem extends Customer {
  totalRooms: number;
  totalMessages: number;
  lastCategoryId: string | null;
  lastCategoryName: string;
  lastRoomId: string | null;
  lastRoomStatus: RoomStatus | null;
  lastMessagePreview: string;
}

export type CustomerExportField =
  | 'fullName'
  | 'phone'
  | 'channelType'
  | 'lineDisplayName'
  | 'notes'
  | 'tags'
  | 'lastCategoryName'
  | 'lastRoomStatus'
  | 'totalRooms'
  | 'totalMessages'
  | 'createdAt'
  | 'lastSeenAt'
  | 'id';

export interface CustomerExportColumnDef {
  key: CustomerExportField;
  label: string;
  description: string;
  excelWidth: number;
  defaultSelected: boolean;
}

export const CUSTOMER_EXPORT_COLUMNS: CustomerExportColumnDef[] = [
  { key: 'fullName', label: 'ชื่อ-นามสกุล', description: 'รวมชื่อและนามสกุลใน 1 คอลัมน์', excelWidth: 26, defaultSelected: true },
  { key: 'phone', label: 'เบอร์โทรศัพท์', description: 'คงเลข 0 ด้านหน้าครบถ้วน', excelWidth: 18, defaultSelected: true },
  { key: 'channelType', label: 'ช่องทางติดต่อ', description: 'แชตหน้าเว็บ หรือ ชื่อ LINE OA', excelWidth: 22, defaultSelected: true },
  { key: 'lineDisplayName', label: 'ชื่อโปรไฟล์ LINE', description: 'ชื่อแสดงผลบน LINE ของลูกค้า', excelWidth: 22, defaultSelected: false },
  { key: 'notes', label: 'รายละเอียดลูกค้า', description: 'บันทึก/ข้อมูลเพิ่มเติมของลูกค้า', excelWidth: 30, defaultSelected: false },
  { key: 'tags', label: 'แท็กสถานะ', description: 'แท็กทั้งหมดของลูกค้า', excelWidth: 22, defaultSelected: true },
  { key: 'lastCategoryName', label: 'หมวดหมู่ล่าสุด', description: 'หัวข้อแชตล่าสุดที่ติดต่อ', excelWidth: 20, defaultSelected: true },
  { key: 'lastRoomStatus', label: 'สถานะแชตล่าสุด', description: 'รอรับแชต / กำลังดูแล / ปิดเคสแล้ว', excelWidth: 16, defaultSelected: true },
  { key: 'totalRooms', label: 'จำนวนรอบแชท', description: 'จำนวนครั้งที่เคยเปิดแชต', excelWidth: 14, defaultSelected: true },
  { key: 'totalMessages', label: 'จำนวนข้อความ', description: 'จำนวนข้อความสะสมทั้งหมด', excelWidth: 14, defaultSelected: true },
  { key: 'createdAt', label: 'ติดต่อครั้งแรก', description: 'วันเวลาที่ทักเข้ามาครั้งแรก', excelWidth: 20, defaultSelected: true },
  { key: 'lastSeenAt', label: 'ติดต่อล่าสุด', description: 'วันเวลาที่ติดต่อครั้งล่าสุด', excelWidth: 20, defaultSelected: true },
  { key: 'id', label: 'รหัสลูกค้า', description: 'รหัสอ้างอิงภายในระบบ', excelWidth: 18, defaultSelected: false },
];

export interface Room {
  id: string;
  customerId: string;
  categoryId: string;
  assignedAdminId: string | null;
  status: RoomStatus;
  channelType?: ChannelType;
  lineChannelId?: string | null;
  lineChannelName?: string | null;
  lineChannelColor?: string | null;
  lineReplyTokenExpiresAt?: number | null;
  lineReplyTokenAvailable?: boolean;
  queuePosition: number | null;
  createdAt: number;
  acceptedAt: number | null;
  resolvedAt: number | null;
  lastMessageAt: number;
  lastMessagePreview: string;
  unreadByAdmin: number;
  csatRating?: number | null;
  csatComment?: string | null;
  csatAt?: number | null;
  isPinned?: boolean;
  isMuted?: boolean;
  // Joined view fields
  customer?: Customer;
  category?: Category;
  assignedAdmin?: Admin | PublicAdminInfo | null;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  customerId: string;
  senderType: SenderType;
  senderId: string | null;
  senderName: string;
  content: string;
  imageUrl: string | null;
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
  attachmentSize?: number | null;
  isInternal?: boolean;
  mentionedAdminIds?: string[];
  channelType?: ChannelType;
  lineDeliveryMethod?: LineDeliveryMethod | null;
  lineDeliveryError?: string | null;
  createdAt: number;
  roomCategoryName?: string;
  roomCreatedAt?: number;
}

export interface CannedResponse {
  id: string;
  shortcut: string;
  title: string;
  content: string;
  categoryId: string | null;
  imageUrl: string | null;
  createdAt: number;
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
  imageUrls: string[];
  isActive: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface HandoffLog {
  id: string;
  roomId: string;
  fromAdminId: string | null;
  fromAdminName: string | null;
  toAdminId: string | null;
  toAdminName: string | null;
  fromCategoryId: string | null;
  fromCategoryName: string | null;
  toCategoryId: string | null;
  toCategoryName: string | null;
  note: string;
  createdAt: number;
}

export type AnalyticsDateRange = 'today' | '7d' | '30d' | 'all' | 'custom';

export interface AnalyticsSummary {
  range: AnalyticsDateRange;
  rangeLabel: string;
  fromTs: number | null;
  toTs: number | null;
  avgWaitSeconds: number;
  activeCount: number;
  queuedCount: number;
  resolvedCount: number;
  totalRooms: number;
  totalCustomers: number;
  returningCustomers: number;
  avgCsat: number | null;
  csatCount: number;
  slaBreachCount: number;
  slaComplianceRate: number;
  categoryBreakdown: Array<{
    categoryId: string;
    categoryName: string;
    color: string;
    total: number;
    queued: number;
    active: number;
    resolved: number;
    avgWaitSeconds: number;
    avgCsat: number | null;
  }>;
  hourlyVolume: Array<{
    hour: string;
    count: number;
  }>;
  volumeGranularity?: 'hour' | 'day' | 'month';
  agentWorkload: Array<{
    adminId: string;
    name: string;
    displayName: string;
    role: string;
    status: AdminStatus;
    activeChats: number;
    resolvedChats: number;
    avgWaitSeconds: number;
    avgCsat: number | null;
    csatCount: number;
  }>;
  channelBreakdown?: Array<{
    channelKey: string;
    channelType: ChannelType;
    lineChannelId: string | null;
    label: string;
    color: string;
    total: number;
    queued: number;
    active: number;
    resolved: number;
    avgWaitSeconds: number;
  }>;
}

export interface WidgetSessionResponse {
  hasActiveRoom?: boolean;
  customer: Customer;
  isReturning: boolean;
  room: Room;
  messages: ChatMessage[];
  hasMoreMessages?: boolean;
  pastRooms: Array<{
    id: string;
    categoryName: string;
    status: RoomStatus;
    createdAt: number;
    resolvedAt: number | null;
  }>;
  sessionToken: string;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  envConfigured: boolean;
}

export interface AuthSessionResponse {
  token?: string;
  admin: Admin;
}

export type WsClientEvent =
  | { type: 'admin:subscribe'; token?: string }
  | { type: 'customer:subscribe'; roomId: string; customerId: string; sessionToken?: string }
  | {
      type: 'message:send';
      roomId: string;
      customerId: string;
      senderType: 'customer' | 'admin';
      senderId: string | null;
      senderName: string;
      content: string;
      imageUrl?: string | null;
      attachmentUrl?: string | null;
      attachmentName?: string | null;
      attachmentMime?: string | null;
      attachmentSize?: number | null;
      isInternal?: boolean;
      mentionedAdminIds?: string[];
      clientMessageId?: string;
      requestId?: string;
    }
  | { type: 'room:accept'; roomId: string; requestId?: string }
  | { type: 'room:handoff'; roomId: string; toAdminId: string | null; toCategoryId: string | null; note: string; requestId?: string }
  | { type: 'room:resolve'; roomId: string; requestId?: string }
  | { type: 'room:mark_read'; roomId: string }
  | { type: 'ping' };

export type WsServerEvent =
  | {
      type: 'init:admin';
      rooms: Room[];
      categories: Category[];
      admins: Admin[];
      tags: Tag[];
      pinnedRoomIds: string[];
      mutedRoomIds: string[];
      siteSettings: SiteSettings;
      faqs: FaqItem[];
      cannedResponses?: CannedResponse[];
      lineChannels?: LineChannelPublic[];
    }
  | {
      type: 'init:customer';
      room: Room;
      messages: ChatMessage[];
      hasMoreMessages?: boolean;
      queuePosition: number | null;
      siteSettings: SiteSettings;
      faqs: FaqItem[];
    }
  | { type: 'room:updated'; room: Room; isNewQueued?: boolean }
  | { type: 'room:removed'; roomId: string }
  | { type: 'queue:position'; roomId: string; queuePosition: number }
  | { type: 'queue:updated'; rooms: Room[]; newQueuedRoomId?: string }
  | { type: 'message:created'; message: ChatMessage; room: Room }
  | { type: 'message:updated'; message: ChatMessage; room: Room }
  | { type: 'admin:mentioned'; roomId: string; fromAdminName: string; content: string; room: Room }
  | { type: 'room:handoff_notice'; roomId: string; handoff: HandoffLog; room: Room; systemMessage: ChatMessage }
  | { type: 'action:ack'; requestId: string; ok: boolean; error?: string; room?: Room; message?: ChatMessage }
  | { type: 'admins:updated'; admins: Admin[] }
  | { type: 'categories:updated'; categories: Category[] }
  | { type: 'tags:updated'; tags: Tag[] }
  | { type: 'pins:updated'; pinnedRoomIds: string[] }
  | { type: 'mutes:updated'; mutedRoomIds: string[] }
  | { type: 'settings:updated'; siteSettings: SiteSettings }
  | { type: 'faqs:updated'; faqs: FaqItem[] }
  | { type: 'canned:updated'; cannedResponses: CannedResponse[] }
  | { type: 'line_channels:updated'; lineChannels: LineChannelPublic[] }
  | { type: 'pong' }
  | { type: 'error'; message: string; code?: string };
