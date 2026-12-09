// Optional Worker environment vars, secrets, and optional Phase C bindings (kept separate from generated worker-configuration.d.ts)
export type LineQueueJob =
  | {
      kind: 'line_media_sync';
      channelId: string;
      roomId: string;
      messageId: string;
      lineMessageId: string;
      msgType: string;
      fileName?: string;
      requestOrigin: string;
    }
  | {
      kind: 'line_multicast_chunk';
      broadcastId: string;
      lineChannelId: string;
      chunkIdx: number;
      totalChunks: number;
      recipients: string[];
      messages: Array<Record<string, unknown>>;
      requestOrigin: string;
    }
  | {
      kind: 'line_mark_read';
      lineChannelId: string;
      markAsReadToken: string;
    }
  | {
      kind: 'line_loading_animation';
      lineChannelId: string;
      lineUserId: string;
      loadingSeconds?: number;
    };

declare global {
  interface Env {
    PUBLIC_CHAT_ORIGIN?: string;
    PUBLIC_MEDIA_ORIGIN?: string;
    DEMO_HOST?: string;
    TURNSTILE_SITE_KEY?: string;
    TURNSTILE_HOSTNAMES?: string;
    TURNSTILE_SECRET_KEY?: string;
    SUPERADMIN_USERNAME?: string;
    SUPERADMIN_PASSWORD?: string;
    WIDGET_SIGNING_SECRET?: string;
    LINE_ENCRYPTION_KEY?: string;
    LINE_ENCRYPTION_KEY_PREV?: string;
    LINE_QUEUE?: Queue<LineQueueJob>;
  }
}
