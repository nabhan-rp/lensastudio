import express from 'express';
import QRCode from 'qrcode';
import { AuthRequest, optionalAuth, requireAuth } from '../middleware/auth.ts';
import {
  appendAuditLog,
  confirmPaymentAndNotify,
  createBookingWithPayment,
  createCustomerReview,
  createPackageItem,
  createPortfolioEntry,
  getBootstrapData,
  getUserByUid,
  listUsers,
  logNotification,
  updateBookingStatusAndDelivery,
  updatePlatformSettings,
  updateUserRole,
  updateUserTwoFactor,
  upsertUserSession,
} from '../db/repository.ts';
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

apiRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

apiRouter.get('/bootstrap', optionalAuth, async (_req, res) => {
  try {
    const data = await getBootstrapData();
    res.json(data);
  } catch (error: any) {
    console.error('Bootstrap fetch failed:', error);
    res.status(500).json({ error: error.message || 'Failed to load platform data' });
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

apiRouter.get('/users', requireAuth, async (_req, res) => {
  try {
    const rows = await listUsers();
    res.json({ users: rows });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to fetch users' });
  }
});

apiRouter.patch('/users/:uid/role', requireAuth, async (req: AuthRequest, res) => {
  try {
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
    res.status(500).json({ error: error.message || 'Failed to update user role' });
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
    res.status(500).json({ error: error.message || 'Failed to create booking' });
  }
});

apiRouter.post('/payments/:id/confirm', optionalAuth, async (req: AuthRequest, res) => {
  try {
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
    res.status(500).json({ error: error.message || 'Payment confirmation failed' });
  }
});

apiRouter.post('/webhooks/qris-gopay', async (req, res) => {
  try {
    const paymentId = Number(req.body?.paymentId);
    const externalRef = String(req.body?.transaction_id || `QRIS-WH-${Date.now()}`);
    if (!paymentId) return res.status(400).json({ error: 'paymentId required' });
    const result = await confirmPaymentAndNotify(paymentId, externalRef);
    if (!result) return res.status(404).json({ error: 'Payment not found' });
    res.json({ received: true, ...result });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Webhook error' });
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
    res.status(500).json({ error: error.message || 'Booking update failed' });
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
    res.status(500).json({ error: error.message || 'Failed to create package' });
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
    res.status(500).json({ error: error.message || 'Failed to add portfolio item' });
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
    res.status(500).json({ error: error.message || 'Failed to submit review' });
  }
});

apiRouter.patch('/settings', requireAuth, async (req: AuthRequest, res) => {
  try {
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
    res.status(500).json({ error: error.message || 'Failed to update settings' });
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
