import express from 'express';
import QRCode from 'qrcode';
import { AuthRequest, optionalAuth, requireAuth } from '../middleware/auth.ts';
import {
  StrictSqlUnavailableError,
  appendAuditLog,
  confirmPaymentAndNotify,
  createBookingWithPayment,
  createCustomerReview,
  createPackageItem,
  createPortfolioEntry,
  getActiveEnvironmentPolicy,
  getBootstrapData,
  getUserByUid,
  listUsers,
  logNotification,
  restoreFullSnapshot,
  updateAppEnvironmentMode,
  updateBookingStatusAndDelivery,
  updatePlatformSettings,
  updateUserRole,
  updateUserTwoFactor,
  upsertUserSession,
} from '../db/repository.ts';
import {
  VALID_ENV_MODES,
  getBootAppEnv,
  isAppEnvLocked,
  resolveEnvironmentPolicy,
} from '../lib/env-policy.ts';
import type { AppEnvironmentMode } from '../types/platform.ts';
import {
  deleteDriveAppFile,
  fetchDriveBackupSnapshotJson,
  getDriveStorageConfig,
  listDriveBackups,
  listDriveCdnFiles,
  runDriveBackupSnapshot,
  uploadFileToDriveCdn,
} from '../lib/google-drive-service.ts';
import { buildOtpAuthUri, generateTotpSecret, verifyTotpCode } from '../lib/totp.ts';
import {
  ChatMode,
  generateMoodboardImage,
  runPhotographyChat,
  searchShootVenuesWithMaps,
  SUPPORTED_ASPECT_RATIOS,
  SupportedAspectRatio,
} from '../lib/gemini-server.ts';

export const apiRouter = express.Router();

function resolveHttpErrorStatus(error: any, defaultStatus = 500): number {
  if (error instanceof StrictSqlUnavailableError || error?.status === 503) return 503;
  if (typeof error?.status === 'number' && error.status >= 400 && error.status < 600) {
    return error.status;
  }
  return defaultStatus;
}

async function assertAdminIfStrict(req: AuthRequest): Promise<void> {
  const policy = await getActiveEnvironmentPolicy();
  if (!policy.enforceStrictAdminRbac) return;
  const dbUser = await getUserByUid(req.user!.uid);
  if (!dbUser || dbUser.role !== 'admin') {
    const err: any = new Error(
      `Strict RBAC enforced in ${policy.mode} mode: Administrator role is required.`
    );
    err.status = 403;
    throw err;
  }
}

apiRouter.get('/health', async (_req, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: policy.mode,
      bootEnv: policy.bootEnv,
      envLocked: policy.envLocked,
      paymentGatewayMode: policy.paymentGatewayMode,
      allowPaymentSimulation: policy.allowPaymentSimulation,
      requireStrictSql: policy.requireStrictSql,
      dbDriverActive: policy.dbDriverActive,
    });
  } catch {
    const fallbackPolicy = resolveEnvironmentPolicy(getBootAppEnv(), 'json_fallback');
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      environment: fallbackPolicy.mode,
      bootEnv: fallbackPolicy.bootEnv,
      envLocked: fallbackPolicy.envLocked,
      paymentGatewayMode: fallbackPolicy.paymentGatewayMode,
      allowPaymentSimulation: fallbackPolicy.allowPaymentSimulation,
      requireStrictSql: fallbackPolicy.requireStrictSql,
      dbDriverActive: fallbackPolicy.dbDriverActive,
    });
  }
});

apiRouter.get('/environment', async (_req, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    res.json({ policy });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to read runtime environment policy',
    });
  }
});

apiRouter.patch('/environment', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (isAppEnvLocked()) {
      return res.status(403).json({
        error: 'Runtime environment switching is locked by LOCK_APP_ENV=true.',
      });
    }

    const rawMode = String(req.body?.mode || '').trim().toLowerCase() as AppEnvironmentMode;
    if (!VALID_ENV_MODES.includes(rawMode)) {
      return res.status(400).json({
        error: `Invalid environment mode. Expected one of: ${VALID_ENV_MODES.join(', ')}`,
      });
    }

    await assertAdminIfStrict(req);

    const actorEmail = req.user!.email || req.user!.uid;
    const policy = await updateAppEnvironmentMode(rawMode, actorEmail);

    try {
      await appendAuditLog({
        actorUid: req.user!.uid,
        actorEmail,
        actorRole: 'admin',
        action: 'APP_ENV_MODE_CHANGED',
        resourceType: 'environment',
        resourceId: policy.mode,
        metadata: {
          mode: policy.mode,
          paymentGatewayMode: policy.paymentGatewayMode,
          allowPaymentSimulation: policy.allowPaymentSimulation,
          requireStrictSql: policy.requireStrictSql,
          autoSeedDemoData: policy.autoSeedDemoData,
        },
        ipAddress: req.ip,
      });
    } catch {
      // Best-effort audit log when switching into strict production without PG connected
    }

    res.json({ policy });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to update runtime environment mode',
    });
  }
});

apiRouter.get('/bootstrap', optionalAuth, async (_req, res) => {
  try {
    const data = await getBootstrapData();
    res.json(data);
  } catch (error: any) {
    console.error('Bootstrap fetch failed:', error);
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to load platform data',
    });
  }
});

apiRouter.post('/auth/session', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email || `${uid}@users.lensastudio.id`;
    const fullName = req.user!.name || req.body?.fullName || email.split('@')[0];
    const avatarUrl = req.user!.picture || req.body?.avatarUrl || '';

    const user = await upsertUserSession({ uid, email, fullName, avatarUrl });
    await appendAuditLog({
      actorUid: uid,
      actorEmail: email,
      actorRole: user.role,
      action: 'USER_GOOGLE_SSO_SIGNIN',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });

    res.json({ user });
  } catch (error: any) {
    console.error('Session sync failed:', error);
    res.status(500).json({ error: error.message || 'Session sync failed' });
  }
});

apiRouter.post('/auth/2fa/setup', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email || 'studio@lensastudio.id';
    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(email, secret, 'LensaStudio');
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
    await updateUserTwoFactor(uid, false, secret);
    res.json({ secret, otpauthUri, qrDataUrl });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '2FA setup failed' });
  }
});

apiRouter.post('/auth/2fa/verify', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const code = String(req.body?.code || '');
    const user = await getUserByUid(uid);
    if (!user || !user.twoFactorSecret) {
      return res.status(400).json({ error: '2FA secret not initialized' });
    }
    const valid = verifyTotpCode(user.twoFactorSecret, code);
    if (!valid) {
      return res.status(400).json({ error: 'Invalid 6-digit authenticator code' });
    }
    const updated = await updateUserTwoFactor(uid, true, user.twoFactorSecret);
    await appendAuditLog({
      actorUid: uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TWO_FACTOR_ENABLED',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });
    res.json({ verified: true, user: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message || '2FA verification failed' });
  }
});

apiRouter.post('/auth/2fa/disable', requireAuth, async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const user = await getUserByUid(uid);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const updated = await updateUserTwoFactor(uid, false, '');
    await appendAuditLog({
      actorUid: uid,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'TWO_FACTOR_DISABLED',
      resourceType: 'user',
      resourceId: uid,
      ipAddress: req.ip,
    });
    res.json({ user: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to disable 2FA' });
  }
});

apiRouter.get('/users', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const rows = await listUsers();
    res.json({ users: rows });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to fetch users',
    });
  }
});

apiRouter.patch('/users/:uid/role', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const targetUid = String(req.params.uid);
    const role = req.body?.role as 'admin' | 'photographer' | 'customer';
    if (!['admin', 'photographer', 'customer'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }
    const updated = await updateUserRole(targetUid, role);
    if (!updated) return res.status(404).json({ error: 'User not found' });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'USER_ROLE_UPDATED',
      resourceType: 'user',
      resourceId: targetUid,
      metadata: { newRole: role },
      ipAddress: req.ip,
    });
    res.json({ user: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to update user role',
    });
  }
});

apiRouter.post('/bookings', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const merchantId = Number(body.merchantId);
    const packageId = Number(body.packageId);
    if (!merchantId || !packageId || !body.sessionDate || !body.startTime || !body.customerEmail) {
      return res.status(400).json({ error: 'Missing required booking fields' });
    }

    // Check slot conflict
    const bootstrap = await getBootstrapData();
    const conflict = bootstrap.bookings.find(
      (b) =>
        b.merchantId === merchantId &&
        b.sessionDate === body.sessionDate &&
        b.startTime === body.startTime &&
        b.status !== 'cancelled'
    );
    if (conflict) {
      return res.status(409).json({ error: 'Selected date and time slot is already booked' });
    }

    const result = await createBookingWithPayment({
      merchantId,
      customerUid: req.user?.uid || `guest-${Date.now()}`,
      customerName: String(body.customerName || 'Guest Client'),
      customerEmail: String(body.customerEmail),
      customerWhatsapp: String(body.customerWhatsapp || ''),
      packageId,
      sessionDate: String(body.sessionDate),
      startTime: String(body.startTime),
      endTime: String(body.endTime || '18:00'),
      venueName: String(body.venueName || 'Studio Location'),
      venueLat: Number(body.venueLat ?? -6.2088),
      venueLng: Number(body.venueLng ?? 106.8456),
      currency: body.currency === 'USD' ? 'USD' : 'IDR',
      gateway: ['qris_gopay', 'midtrans', 'xendit', 'stripe'].includes(body.gateway)
        ? body.gateway
        : 'qris_gopay',
      notes: String(body.notes || ''),
    });

    const qrDataUrl = result.payment.qrisPayload
      ? await QRCode.toDataURL(result.payment.qrisPayload, { width: 260, margin: 1 })
      : '';

    await appendAuditLog({
      actorUid: req.user?.uid || 'guest',
      actorEmail: String(body.customerEmail),
      actorRole: 'customer',
      action: 'BOOKING_CREATED',
      resourceType: 'booking',
      resourceId: result.booking.bookingCode,
      metadata: { gateway: result.payment.gateway, merchantId },
      ipAddress: req.ip,
    });

    res.status(201).json({ ...result, qrDataUrl });
  } catch (error: any) {
    console.error('Create booking failed:', error);
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to create booking',
    });
  }
});

apiRouter.post('/payments/:id/confirm', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const policy = await getActiveEnvironmentPolicy();
    if (!policy.allowPaymentSimulation) {
      return res.status(403).json({
        error: `One-click payment simulation is disabled in ${policy.mode} mode. Awaiting verified gateway webhook settlement.`,
      });
    }

    const paymentId = Number(req.params.id);
    const result = await confirmPaymentAndNotify(paymentId, req.body?.externalRef);
    if (!result) return res.status(404).json({ error: 'Payment not found' });

    await appendAuditLog({
      actorUid: req.user?.uid || 'payment-webhook',
      actorEmail: result.booking?.customerEmail || 'gateway@lensastudio.id',
      actorRole: 'customer',
      action: 'PAYMENT_CONFIRMED',
      resourceType: 'payment',
      resourceId: String(paymentId),
      metadata: { gateway: result.payment.gateway, amount: result.payment.amount },
      ipAddress: req.ip,
    });

    res.json(result);
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Payment confirmation failed',
    });
  }
});

apiRouter.post('/webhooks/qris-gopay', async (req, res) => {
  try {
    const configuredSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (configuredSecret) {
      const incomingSecret = String(req.headers['x-webhook-secret'] || '');
      if (incomingSecret !== configuredSecret) {
        return res.status(401).json({ error: 'Invalid payment webhook secret' });
      }
    }

    const paymentId = Number(req.body?.paymentId);
    const externalRef = String(req.body?.transaction_id || `QRIS-WH-${Date.now()}`);
    if (!paymentId) return res.status(400).json({ error: 'paymentId required' });
    const result = await confirmPaymentAndNotify(paymentId, externalRef);
    if (!result) return res.status(404).json({ error: 'Payment not found' });
    res.json({ received: true, ...result });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Webhook error',
    });
  }
});

apiRouter.patch('/bookings/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const bookingId = Number(req.params.id);
    const updates: Record<string, string> = {};
    if (typeof req.body?.status === 'string') updates.status = req.body.status;
    if (typeof req.body?.deliveryDriveUrl === 'string') {
      updates.deliveryDriveUrl = req.body.deliveryDriveUrl;
    }
    if (typeof req.body?.googleCalendarEventId === 'string') {
      updates.googleCalendarEventId = req.body.googleCalendarEventId;
    }

    const updated = await updateBookingStatusAndDelivery(bookingId, updates);
    if (!updated) return res.status(404).json({ error: 'Booking not found' });

    if (updates.status === 'completed' && updates.deliveryDriveUrl) {
      await logNotification({
        bookingId,
        channel: 'whatsapp',
        recipient: updated.customerWhatsapp || updated.customerEmail,
        templateKey: 'gallery_ready',
        messagePreview: `Galeri foto ${updated.bookingCode} sudah siap di Google Drive & CDN: ${updates.deliveryDriveUrl}`,
        status: 'sent',
      });
    }

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'studio',
      actorRole: 'photographer',
      action: 'BOOKING_UPDATED',
      resourceType: 'booking',
      resourceId: updated.bookingCode,
      metadata: updates,
      ipAddress: req.ip,
    });

    res.json({ booking: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Booking update failed',
    });
  }
});

apiRouter.post('/packages', requireAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const pkg = await createPackageItem({
      merchantId: Number(body.merchantId || 1),
      title: String(body.title),
      category: String(body.category || 'Editorial'),
      description: String(body.description || ''),
      durationMinutes: Number(body.durationMinutes || 180),
      priceIdr: Number(body.priceIdr || 3500000),
      priceUsd: Number(body.priceUsd || 225),
      deliverables: Array.isArray(body.deliverables) ? body.deliverables : ['High-Res Gallery'],
    });
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'photographer',
      actorRole: 'photographer',
      action: 'PACKAGE_CREATED',
      resourceType: 'package',
      resourceId: String(pkg.id),
      ipAddress: req.ip,
    });
    res.status(201).json({ package: pkg });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to create package',
    });
  }
});

apiRouter.post('/portfolio', requireAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const item = await createPortfolioEntry({
      merchantId: Number(body.merchantId || 1),
      title: String(body.title),
      category: String(body.category || 'Editorial'),
      imageUrl: String(body.imageUrl || '/src/assets/images/portfolio_fashion_monochrome_1795157744766.jpg'),
      aspectRatio: String(body.aspectRatio || '4:3'),
      cameraModel: String(body.cameraModel || 'Leica SL3'),
      lens: String(body.lens || '35mm f/1.4'),
      aperture: String(body.aperture || 'f/2.0'),
      shutterSpeed: String(body.shutterSpeed || '1/400s'),
      iso: String(body.iso || 'ISO 100'),
      locationName: String(body.locationName || 'Jakarta'),
    });
    res.status(201).json({ item });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to add portfolio item',
    });
  }
});

apiRouter.post('/reviews', optionalAuth, async (req: AuthRequest, res) => {
  try {
    const body = req.body || {};
    const rating = Math.min(5, Math.max(1, Number(body.rating || 5)));
    const review = await createCustomerReview({
      bookingId: Number(body.bookingId),
      merchantId: Number(body.merchantId),
      customerUid: req.user?.uid || 'guest-reviewer',
      customerName: String(body.customerName || 'Client'),
      rating,
      comment: String(body.comment || ''),
    });
    res.status(201).json({ review });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to submit review',
    });
  }
});

apiRouter.patch('/settings', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const body = req.body || {};
    const allowed: Record<string, any> = { updatedBy: req.user!.email || req.user!.uid };
    const keys = [
      'tenancyMode',
      'primaryMerchantId',
      'themeMode',
      'activeThemeXml',
      'customCss',
      'smtpConfigJson',
      'whatsappConfigJson',
      'storageConfigJson',
      'dbEndpointsJson',
    ];
    for (const k of keys) {
      if (body[k] !== undefined) allowed[k] = body[k];
    }

    const updated = await updatePlatformSettings(allowed);
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'PLATFORM_SETTINGS_UPDATED',
      resourceType: 'platform_settings',
      resourceId: '1',
      metadata: { updatedKeys: Object.keys(allowed) },
      ipAddress: req.ip,
    });
    res.json({ settings: updated });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error.message || 'Failed to update settings',
    });
  }
});

apiRouter.post('/notifications/test', requireAuth, async (req: AuthRequest, res) => {
  try {
    const channel = (req.body?.channel || 'whatsapp') as 'whatsapp' | 'email' | 'google_chat';
    const recipient = String(req.body?.recipient || req.user?.email || '+6281100009999');
    const messagePreview = String(
      req.body?.message || 'Test notifikasi otomatis LensaStudio: Jadwal sesi & invoice tersinkron.'
    );
    const logged = await logNotification({
      channel,
      recipient,
      templateKey: 'admin_test_dispatch',
      messagePreview,
      status: 'sent',
    });
    res.json({ notification: logged });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Notification test failed' });
  }
});

apiRouter.get('/reports/monthly', optionalAuth, async (req, res) => {
  try {
    const month = String(req.query.month || '2026-11');
    const data = await getBootstrapData();

    const merchantBreakdown = data.merchants.map((m) => {
      const mBookings = data.bookings.filter(
        (b) => b.merchantId === m.id && (b.sessionDate.startsWith(month) || month === 'all')
      );
      const mPayments = data.payments.filter((p) => p.merchantId === m.id && p.status === 'paid');
      const grossIdr = mPayments.reduce(
        (acc, p) => acc + (p.currency === 'USD' ? p.amount * 15800 : p.amount),
        0
      );
      const commissionIdr = Math.round((grossIdr * m.commissionRateBps) / 10000);
      return {
        merchantId: m.id,
        studioName: m.studioName,
        city: m.city,
        bookingsCount: mBookings.length,
        completedCount: mBookings.filter((b) => b.status === 'completed').length,
        grossIdr,
        commissionIdr,
        netPayoutIdr: grossIdr - commissionIdr,
      };
    });

    const totalGrossIdr = merchantBreakdown.reduce((a, b) => a + b.grossIdr, 0);
    const totalCommissionIdr = merchantBreakdown.reduce((a, b) => a + b.commissionIdr, 0);

    res.json({
      month,
      generatedAt: new Date().toISOString(),
      totalGrossIdr,
      totalCommissionIdr,
      totalBookings: data.bookings.length,
      merchantBreakdown,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to generate monthly report' });
  }
});

apiRouter.post('/ai/chat', async (req, res) => {
  try {
    const message = String(req.body?.message || '');
    if (!message.trim()) return res.status(400).json({ error: 'Message is required' });

    const mode = (['fast', 'concierge', 'strategist'].includes(req.body?.mode)
      ? req.body.mode
      : 'concierge') as ChatMode;
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-10) : [];
    const language = req.body?.language === 'en' ? 'en' : 'id';
    const useSearchGrounding = Boolean(req.body?.useSearchGrounding);

    const result = await runPhotographyChat({
      message,
      history,
      mode,
      language,
      useSearchGrounding,
    });
    res.json(result);
  } catch (error: any) {
    console.error('AI chat error:', error);
    const status = error?.status === 429 ? 429 : error?.status === 403 ? 403 : 500;
    res.status(status).json({
      error:
        error?.message ||
        'AI Concierge unavailable. Verify GEMINI_API_KEY in Settings > Secrets.',
    });
  }
});

apiRouter.post('/ai/venue-search', async (req, res) => {
  try {
    const query = String(req.body?.query || '');
    if (!query.trim()) return res.status(400).json({ error: 'Query is required' });
    const result = await searchShootVenuesWithMaps({
      query,
      latitude: typeof req.body?.latitude === 'number' ? req.body.latitude : undefined,
      longitude: typeof req.body?.longitude === 'number' ? req.body.longitude : undefined,
      language: req.body?.language === 'en' ? 'en' : 'id',
    });
    res.json(result);
  } catch (error: any) {
    console.error('Maps grounding error:', error);
    res.status(500).json({ error: error?.message || 'Venue search failed' });
  }
});

apiRouter.post('/ai/moodboard', async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '');
    if (!prompt.trim()) return res.status(400).json({ error: 'Prompt is required' });
    const aspectRatio = SUPPORTED_ASPECT_RATIOS.includes(req.body?.aspectRatio)
      ? (req.body.aspectRatio as SupportedAspectRatio)
      : '4:3';
    const highQuality = Boolean(req.body?.highQuality);

    const result = await generateMoodboardImage({ prompt, aspectRatio, highQuality });
    res.json(result);
  } catch (error: any) {
    console.error('Moodboard generation error:', error);
    const msg = error?.message || 'Image generation failed';
    const status = msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('billing')
      ? 403
      : msg.includes('429')
        ? 429
        : 500;
    res.status(status).json({
      error:
        status === 403 || status === 429
          ? 'Studio image generation requires a billing-enabled Gemini API key in Settings > Secrets.'
          : msg,
    });
  }
});

// ==================== SEPARATED GOOGLE DRIVE BACKUP & CDN ROUTES ====================

function extractWorkspaceToken(req: express.Request): string | null {
  const headerToken = req.headers['x-workspace-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  return null;
}

apiRouter.get('/drive/config', optionalAuth, async (_req, res) => {
  try {
    const config = await getDriveStorageConfig();
    res.json({
      googleDriveBackup: config.googleDriveBackup,
      googleDriveCdn: config.googleDriveCdn,
    });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to read Google Drive configuration' });
  }
});

apiRouter.patch('/drive/config', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const current = await getDriveStorageConfig();
    const body = req.body || {};

    const nextBackup = {
      ...current.googleDriveBackup,
      ...(body.googleDriveBackup || {}),
    };
    if (typeof body.isPrivateAppDataBackup === 'boolean') {
      nextBackup.isPrivateAppDataBackup = body.isPrivateAppDataBackup;
    }
    nextBackup.visibilityMode = nextBackup.isPrivateAppDataBackup
      ? 'private_appdata'
      : 'open_mydrive';
    nextBackup.appManagedOnly = true;

    const nextCdn = {
      ...current.googleDriveCdn,
      ...(body.googleDriveCdn || {}),
    };

    const nextStorage = {
      ...current,
      googleDriveBackup: nextBackup,
      googleDriveCdn: nextCdn,
    };

    await updatePlatformSettings({
      storageConfigJson: JSON.stringify(nextStorage),
      updatedBy: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_SEPARATED_CONFIG_UPDATED',
      resourceType: 'storage_config',
      resourceId: nextBackup.visibilityMode,
      metadata: {
        isPrivateAppDataBackup: nextBackup.isPrivateAppDataBackup,
        backupEnabled: nextBackup.enabled,
        cdnEnabled: nextCdn.enabled,
        cdnAutoShareEveryone: nextCdn.autoShareEveryone,
      },
      ipAddress: req.ip,
    });

    res.json({
      googleDriveBackup: nextBackup,
      googleDriveCdn: nextCdn,
    });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Failed to save Google Drive config',
    });
  }
});

apiRouter.get('/drive/backup/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Workspace access token required. Please sign in with Google SSO.',
      });
    }
    const result = await listDriveBackups(workspaceToken);
    res.json(result);
  } catch (error: any) {
    const status = error?.status === 401 || error?.status === 403 ? error.status : 500;
    res.status(status).json({ error: error?.message || 'Failed to list Google Drive backups' });
  }
});

apiRouter.post('/drive/backup', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Workspace access token required. Please sign in with Google SSO.',
      });
    }

    const result = await runDriveBackupSnapshot(
      workspaceToken,
      req.user!.email || req.user!.uid
    );

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: result.isPrivateAppDataBackup
        ? 'DRIVE_BACKUP_PRIVATE_APPDATA'
        : 'DRIVE_BACKUP_OPEN_MYDRIVE',
      resourceType: 'google_drive_backup',
      resourceId: result.file.id,
      metadata: {
        fileName: result.file.name,
        visibilityMode: result.visibilityMode,
        counts: result.counts,
      },
      ipAddress: req.ip,
    });

    res.status(201).json(result);
  } catch (error: any) {
    const status = error?.status === 401 || error?.status === 403 ? error.status : 500;
    res.status(status).json({ error: error?.message || 'Google Drive backup failed' });
  }
});

apiRouter.get('/drive/backup/:fileId/download', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Workspace access token required.' });
    }
    const { meta, snapshot } = await fetchDriveBackupSnapshotJson(
      workspaceToken,
      String(req.params.fileId)
    );
    res.json({ fileName: meta.name, snapshot });
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to download backup snapshot' });
  }
});

apiRouter.post('/drive/backup/:fileId/restore', requireAuth, async (req: AuthRequest, res) => {
  try {
    await assertAdminIfStrict(req);
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Workspace access token required.' });
    }
    const fileId = String(req.params.fileId);
    const { meta, snapshot } = await fetchDriveBackupSnapshotJson(workspaceToken, fileId);
    const restored = await restoreFullSnapshot(snapshot);

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_BACKUP_SNAPSHOT_RESTORED',
      resourceType: 'google_drive_backup',
      resourceId: fileId,
      metadata: { fileName: meta.name, counts: restored.counts },
      ipAddress: req.ip,
    });

    res.json({ fileName: meta.name, ...restored });
  } catch (error: any) {
    res.status(resolveHttpErrorStatus(error)).json({
      error: error?.message || 'Backup restore failed',
    });
  }
});

apiRouter.delete('/drive/backup/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Workspace access token required.' });
    }
    const result = await deleteDriveAppFile(workspaceToken, String(req.params.fileId));
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_BACKUP_DELETED',
      resourceType: 'google_drive_backup',
      resourceId: result.id,
      metadata: { fileName: result.name },
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to delete backup snapshot' });
  }
});

apiRouter.get('/drive/cdn/files', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Workspace access token required. Please sign in with Google SSO.',
      });
    }
    const result = await listDriveCdnFiles(workspaceToken);
    res.json(result);
  } catch (error: any) {
    const status = error?.status === 401 || error?.status === 403 ? error.status : 500;
    res.status(status).json({ error: error?.message || 'Failed to list Google Drive CDN files' });
  }
});

apiRouter.post('/drive/cdn/upload', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({
        error: 'Google Workspace access token required. Please sign in with Google SSO.',
      });
    }

    const { fileName, mimeType, base64Data, merchantId, bookingCode } = req.body || {};
    if (!fileName || !base64Data) {
      return res.status(400).json({ error: 'fileName and base64Data are required' });
    }

    const cleanBase64 = String(base64Data).includes(',')
      ? String(base64Data).split(',')[1]
      : String(base64Data);
    const buffer = Buffer.from(cleanBase64, 'base64');

    const uploaded = await uploadFileToDriveCdn(workspaceToken, {
      fileName: String(fileName),
      mimeType: String(mimeType || 'image/jpeg'),
      buffer,
      merchantId: merchantId ? Number(merchantId) : undefined,
      bookingCode: bookingCode ? String(bookingCode) : undefined,
      actorEmail: req.user!.email || req.user!.uid,
    });

    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'photographer',
      actorRole: 'photographer',
      action: 'DRIVE_CDN_ASSET_UPLOADED',
      resourceType: 'google_drive_cdn',
      resourceId: uploaded.id,
      metadata: {
        fileName: uploaded.name,
        sharedForEveryone: uploaded.sharedForEveryone,
        directCdnUrl: uploaded.directCdnUrl,
      },
      ipAddress: req.ip,
    });

    res.status(201).json({ file: uploaded });
  } catch (error: any) {
    const status = error?.status === 401 || error?.status === 403 ? error.status : 500;
    res.status(status).json({ error: error?.message || 'Google Drive CDN upload failed' });
  }
});

apiRouter.delete('/drive/cdn/files/:fileId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const workspaceToken = extractWorkspaceToken(req);
    if (!workspaceToken) {
      return res.status(401).json({ error: 'Google Workspace access token required.' });
    }
    const result = await deleteDriveAppFile(workspaceToken, String(req.params.fileId));
    await appendAuditLog({
      actorUid: req.user!.uid,
      actorEmail: req.user!.email || 'admin',
      actorRole: 'admin',
      action: 'DRIVE_CDN_ASSET_DELETED',
      resourceType: 'google_drive_cdn',
      resourceId: result.id,
      metadata: { fileName: result.name },
      ipAddress: req.ip,
    });
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error?.message || 'Failed to delete CDN file' });
  }
});
