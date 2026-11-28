import dns from 'node:dns/promises';
import net from 'node:net';
import type { SettingsService } from '../settings/settings-service.js';
import { isPrivateOrReservedIp } from '../routes/settings.js';

async function isSafePublicWebhookUrl(raw: string): Promise<boolean> {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      return false;
    }
    if (net.isIP(host) !== 0) return !isPrivateOrReservedIp(host);
    const records = await dns.lookup(host, { all: true });
    return records.length > 0 && !records.some((r) => isPrivateOrReservedIp(r.address));
  } catch {
    return false;
  }
}

/**
 * Multi-channel DevOps Alerting Service.
 *
 * Delivers operational alerts to configured Webhook, Discord, and/or Telegram
 * channels when:
 *  - a cloud storage account crosses the configured quota threshold (default 90%)
 *  - an integrity scrub detects at-risk chunks
 *  - an automated backup fails
 *  - an administrator triggers a live test alert from Settings
 *
 * Never throws unhandled network errors into the caller; always returns a
 * per-channel delivery receipt.
 */

export type AlertSeverity = 'info' | 'warning' | 'critical';

export interface AlertPayload {
  event: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ChannelReceipt {
  channel: 'webhook' | 'discord' | 'telegram';
  ok: boolean;
  httpStatus?: number;
  error?: string;
}

export interface AlertDispatchResult {
  sentAt: string;
  configuredChannels: number;
  receipts: ChannelReceipt[];
}

const DISPATCH_TIMEOUT_MS = 8000;

export class AlertService {
  constructor(private readonly settings: SettingsService) {}

  async dispatch(payload: AlertPayload, options: { force?: boolean } = {}): Promise<AlertDispatchResult> {
    const all = this.settings.all();
    const sentAt = new Date().toISOString();
    if (!options.force && !all['alerts.enabled']) {
      return { sentAt, configuredChannels: 0, receipts: [] };
    }

    const webhookUrl = all['alerts.webhookUrl'];
    const discordUrl = all['alerts.discordWebhookUrl'];
    const telegramBot = all['alerts.telegramBotToken'];
    const telegramChat = all['alerts.telegramChatId'];

    const tasks: Array<Promise<ChannelReceipt>> = [];

    if (webhookUrl) {
      tasks.push(this.sendWebhook(webhookUrl, payload, sentAt));
    }
    if (discordUrl) {
      tasks.push(this.sendDiscord(discordUrl, payload, sentAt));
    }
    if (telegramBot && telegramChat) {
      tasks.push(this.sendTelegram(telegramBot, telegramChat, payload));
    }

    const receipts = await Promise.all(tasks);
    return { sentAt, configuredChannels: tasks.length, receipts };
  }

  private async sendWebhook(url: string, payload: AlertPayload, timestamp: string): Promise<ChannelReceipt> {
    if (!(await isSafePublicWebhookUrl(url))) {
      return { channel: 'webhook', ok: false, error: 'Blocked private or invalid webhook host' };
    }
    try {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'CloudNest-Alerts/1.0' },
        body: JSON.stringify({
          source: 'cloudnest',
          timestamp,
          ...payload,
        }),
        signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
      });
      return {
        channel: 'webhook',
        ok: res.ok,
        httpStatus: res.status,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        channel: 'webhook',
        ok: false,
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  private async sendDiscord(url: string, payload: AlertPayload, timestamp: string): Promise<ChannelReceipt> {
    if (!(await isSafePublicWebhookUrl(url))) {
      return { channel: 'discord', ok: false, error: 'Blocked private or invalid webhook host' };
    }
    const color = payload.severity === 'critical' ? 0xdc2626 : payload.severity === 'warning' ? 0xf59e0b : 0x2563eb;
    try {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'CloudNest Alerts',
          embeds: [
            {
              title: `[${payload.severity.toUpperCase()}] ${payload.title}`,
              description: payload.message,
              color,
              timestamp,
              footer: { text: `CloudNest · ${payload.event}` },
            },
          ],
        }),
        signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
      });
      return {
        channel: 'discord',
        ok: res.ok,
        httpStatus: res.status,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        channel: 'discord',
        ok: false,
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }

  private async sendTelegram(botToken: string, chatId: string, payload: AlertPayload): Promise<ChannelReceipt> {
    const icon = payload.severity === 'critical' ? '🚨' : payload.severity === 'warning' ? '⚠️' : 'ℹ️';
    const text = `${icon} CloudNest — ${payload.title}\n${payload.message}\nEvent: ${payload.event}`;
    try {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
        }),
        signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
      });
      return {
        channel: 'telegram',
        ok: res.ok,
        httpStatus: res.status,
        ...(res.ok ? {} : { error: `HTTP ${res.status}` }),
      };
    } catch (err) {
      return {
        channel: 'telegram',
        ok: false,
        error: err instanceof Error ? err.message : 'Network error',
      };
    }
  }
}
