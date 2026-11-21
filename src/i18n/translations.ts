import { AppCurrency, AppLanguage } from '../types/platform.ts';

export function formatCurrency(
  amountIdr: number,
  amountUsd: number | undefined,
  currency: AppCurrency
): string {
  if (currency === 'USD') {
    const usd = amountUsd ?? Math.round(amountIdr / 15800);
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 0,
    }).format(usd);
  }
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(amountIdr);
}

export const TRANSLATIONS: Record<
  AppLanguage,
  {
    nav: {
      studios: string;
      portfolio: string;
      packages: string;
      blog: string;
      dashboard: string;
      support: string;
      apiDocs: string;
      faq: string;
      bookNow: string;
    };
    hero: {
      eyebrowMulti: string;
      eyebrowSingle: string;
      headlineMulti: string;
      headlineSingle: string;
      leadMulti: string;
      leadSingle: string;
      primaryCta: string;
      secondaryCta: string;
      kpiStudios: string;
      kpiSessions: string;
      kpiRating: string;
      kpiDelivery: string;
    };
    sections: {
      portfolioTitle: string;
      portfolioSub: string;
      packagesTitle: string;
      packagesSub: string;
      reviewsTitle: string;
      blogTitle: string;
      blogSub: string;
      moodboardTitle: string;
      moodboardSub: string;
      faqTitle: string;
    };
    booking: {
      title: string;
      selectStudio: string;
      selectPackage: string;
      dateLabel: string;
      timeLabel: string;
      venueLabel: string;
      venuePlaceholder: string;
      scoutVenue: string;
      nameLabel: string;
      emailLabel: string;
      whatsappLabel: string;
      notesLabel: string;
      paymentMethod: string;
      submitBooking: string;
      qrisInstruction: string;
      confirmPayment: string;
      paymentSuccess: string;
    };
    dashboard: {
      title: string;
      roleCustomer: string;
      rolePhotographer: string;
      roleAdmin: string;
      tenancyLabel: string;
      saasMulti: string;
      singleMerchant: string;
    };
  }
> = {
  id: {
    nav: {
      studios: 'Studio',
      portfolio: 'Portofolio',
      packages: 'Paket',
      blog: 'Jurnal & Berita',
      dashboard: 'Dasbor',
      support: 'Bantuan',
      apiDocs: 'API v1',
      faq: 'FAQ',
      bookNow: 'Pesan Sesi',
    },
    hero: {
      eyebrowMulti: 'Kurasi Studio Fotografi Terverifikasi · Indonesia & Global',
      eyebrowSingle: 'Studio Fotografi Editorial & Komersial Resmi',
      headlineMulti: 'Pesan sesi fotografi kurasi terbaik dengan jadwal & pembayaran otomatis.',
      headlineSingle: 'Dokumentasi visual presisi untuk pernikahan, arsitektur, dan kampanye merek.',
      leadMulti:
        'Jelajahi portofolio berstandar galeri, cek ketersediaan Google Calendar secara langsung, bayar melalui QRIS GoPay atau kartu internasional, dan terima galeri resolusi penuh via Google Drive & CDN.',
      leadSingle:
        'Jadwalkan sesi pemotretan langsung bersama tim fotografer kami dengan sinkronisasi Google Calendar, pembayaran instan QRIS GoPay, dan pengiriman file master melalui Google Drive.',
      primaryCta: 'Mulai Pemesanan',
      secondaryCta: 'Lihat Portofolio',
      kpiStudios: 'Studio Terkurasi',
      kpiSessions: 'Sesi Tersinkron',
      kpiRating: 'Rata-rata Ulasan',
      kpiDelivery: 'Pengiriman Galeri',
    },
    sections: {
      portfolioTitle: 'Galeri Portofolio Terpilih',
      portfolioSub: 'Klik setiap karya untuk memeriksa metadata EXIF, lensa, pencahayaan, dan lokasi.',
      packagesTitle: 'Paket Layanan & Harga Transparan',
      packagesSub: 'Pilih paket pemotretan dengan dukungan pembayaran IDR (QRIS GoPay) maupun USD.',
      reviewsTitle: 'Ulasan Klien Terverifikasi',
      blogTitle: 'Jurnal Editorial, Teknik & Berita Studio',
      blogSub: 'Catatan pencahayaan, kisah klien terkurasi, serta pembaruan infrastruktur LensaStudio.',
      moodboardTitle: 'Studio Moodboard AI & Rasio Aspek',
      moodboardSub: 'Simulasikan arah pencahayaan dan komposisi bingkai sebelum hari pemotretan.',
      faqTitle: 'Pertanyaan yang Sering Diajukan',
    },
    booking: {
      title: 'Pemesanan Sesi Fotografi',
      selectStudio: 'Pilih Studio',
      selectPackage: 'Pilih Paket',
      dateLabel: 'Tanggal Sesi',
      timeLabel: 'Jam Mulai',
      venueLabel: 'Lokasi Pemotretan',
      venuePlaceholder: 'Cari taman, hotel, atau studio di Jakarta / Bali...',
      scoutVenue: 'Rekomendasi Peta AI',
      nameLabel: 'Nama Lengkap',
      emailLabel: 'Email Aktif',
      whatsappLabel: 'Nomor WhatsApp',
      notesLabel: 'Catatan Konsep / Kebutuhan Khusus',
      paymentMethod: 'Metode Pembayaran',
      submitBooking: 'Buat Tagihan & QRIS',
      qrisInstruction: 'Pindai QRIS dinamis ini melalui GoPay, OVO, Dana, atau aplikasi bank Anda.',
      confirmPayment: 'Konfirmasi Pembayaran Selesai',
      paymentSuccess: 'Pembayaran berhasil! Notifikasi WhatsApp & email telah dikirim otomatis.',
    },
    dashboard: {
      title: 'Pusat Operasi LensaStudio',
      roleCustomer: 'Pelanggan',
      rolePhotographer: 'Fotografer / Merchant',
      roleAdmin: 'Admin Platform',
      tenancyLabel: 'Mode Arsitektur',
      saasMulti: 'Multi-Merchant SaaS',
      singleMerchant: 'Single Studio',
    },
  },
  en: {
    nav: {
      studios: 'Studios',
      portfolio: 'Portfolio',
      packages: 'Packages',
      blog: 'Blog & News',
      dashboard: 'Dashboard',
      support: 'Support',
      apiDocs: 'API v1',
      faq: 'FAQ',
      bookNow: 'Book Session',
    },
    hero: {
      eyebrowMulti: 'Curated Photography Marketplace · Indonesia & Worldwide',
      eyebrowSingle: 'Flagship Editorial & Commercial Photography Studio',
      headlineMulti: 'Book curated photography studios with live calendar sync and instant QRIS.',
      headlineSingle: 'Precision visual storytelling for weddings, architecture, and luxury brands.',
      leadMulti:
        'Explore EXIF-annotated portfolios, reserve real-time slots synced with Google Calendar, pay seamlessly with QRIS GoPay or global cards, and receive full-res Google Drive + CDN galleries.',
      leadSingle:
        'Reserve your shoot directly with our studio photographers featuring Google Calendar availability, instant QRIS GoPay or Stripe checkout, and encrypted Google Drive delivery.',
      primaryCta: 'Book a Session',
      secondaryCta: 'Explore Portfolio',
      kpiStudios: 'Curated Studios',
      kpiSessions: 'Synced Sessions',
      kpiRating: 'Verified Rating',
      kpiDelivery: 'Cloud Delivery',
    },
    sections: {
      portfolioTitle: 'Selected Portfolio Works',
      portfolioSub: 'Inspect any frame for complete camera, lens, exposure EXIF telemetry, and venue credits.',
      packagesTitle: 'Photography Packages & Pricing',
      packagesSub: 'Transparent IDR (QRIS GoPay) and USD (Card) pricing with instant booking confirmation.',
      reviewsTitle: 'Verified Client Reviews',
      blogTitle: 'Editorial Journal & Studio News',
      blogSub: 'Lighting essays, commissioned client field notes, and LensaStudio platform releases.',
      moodboardTitle: 'AI Moodboard & Aspect Ratio Studio',
      moodboardSub: 'Preview lighting direction and framing across cinema and editorial aspect ratios.',
      faqTitle: 'Frequently Asked Questions',
    },
    booking: {
      title: 'Reserve Photography Session',
      selectStudio: 'Select Studio',
      selectPackage: 'Select Package',
      dateLabel: 'Session Date',
      timeLabel: 'Start Time',
      venueLabel: 'Shoot Venue / Location',
      venuePlaceholder: 'Search courtyard, heritage hotel, or studio...',
      scoutVenue: 'AI Maps Scout',
      nameLabel: 'Full Name',
      emailLabel: 'Email Address',
      whatsappLabel: 'WhatsApp Number',
      notesLabel: 'Creative Brief / Notes',
      paymentMethod: 'Payment Gateway',
      submitBooking: 'Generate Invoice & QRIS',
      qrisInstruction: 'Scan this dynamic EMVCo QRIS using GoPay, OVO, Dana, or mobile banking.',
      confirmPayment: 'Confirm Payment Settled',
      paymentSuccess: 'Payment verified! Automated WhatsApp & email confirmations dispatched.',
    },
    dashboard: {
      title: 'LensaStudio Operations Console',
      roleCustomer: 'Customer',
      rolePhotographer: 'Photographer / Merchant',
      roleAdmin: 'Platform Admin',
      tenancyLabel: 'Tenancy Mode',
      saasMulti: 'Multi-Merchant SaaS',
      singleMerchant: 'Single Studio',
    },
  },
};
