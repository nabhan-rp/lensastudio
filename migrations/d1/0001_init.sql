-- LensaStudio Cloudflare D1 / SQLite Schema Migration (0001_init)
-- Compatible with `wrangler d1 execute <DB_NAME> --remote --file=migrations/d1/0001_init.sql`

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'customer',
  staff_department TEXT NOT NULL DEFAULT '',
  assigned_merchant_id INTEGER,
  kyc_status TEXT NOT NULL DEFAULT 'unverified',
  two_factor_enabled INTEGER NOT NULL DEFAULT 0,
  two_factor_secret TEXT NOT NULL DEFAULT '',
  preferred_lang TEXT NOT NULL DEFAULT 'id',
  preferred_currency TEXT NOT NULL DEFAULT 'IDR',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS merchants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_uid TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  studio_name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  latitude REAL NOT NULL DEFAULT -6.2088,
  longitude REAL NOT NULL DEFAULT 106.8456,
  avatar_url TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  qris_merchant_id TEXT NOT NULL DEFAULT 'ID1020030040500',
  qris_merchant_name TEXT NOT NULL DEFAULT 'LENSASTUDIO',
  rating_avg REAL NOT NULL DEFAULT 4.9,
  review_count INTEGER NOT NULL DEFAULT 0,
  commission_rate_bps INTEGER NOT NULL DEFAULT 800,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 180,
  price_idr INTEGER NOT NULL,
  price_usd INTEGER NOT NULL,
  deliverables_json TEXT NOT NULL DEFAULT '[]',
  is_featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS portfolio_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  image_url TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL DEFAULT '4:3',
  camera_model TEXT NOT NULL DEFAULT 'Leica SL3',
  lens TEXT NOT NULL DEFAULT '35mm f/1.4 APO',
  aperture TEXT NOT NULL DEFAULT 'f/1.8',
  shutter_speed TEXT NOT NULL DEFAULT '1/500s',
  iso TEXT NOT NULL DEFAULT 'ISO 100',
  location_name TEXT NOT NULL DEFAULT 'Jakarta',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_code TEXT NOT NULL UNIQUE,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  customer_uid TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_whatsapp TEXT NOT NULL DEFAULT '',
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  session_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  venue_name TEXT NOT NULL,
  venue_lat REAL NOT NULL DEFAULT -6.2088,
  venue_lng REAL NOT NULL DEFAULT 106.8456,
  status TEXT NOT NULL DEFAULT 'pending_payment',
  total_amount_idr INTEGER NOT NULL,
  total_amount_usd INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IDR',
  google_calendar_event_id TEXT NOT NULL DEFAULT '',
  delivery_drive_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  gateway TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IDR',
  qris_payload TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  external_ref TEXT NOT NULL DEFAULT '',
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  customer_uid TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT NOT NULL,
  verified_session INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER,
  channel TEXT NOT NULL,
  recipient TEXT NOT NULL,
  template_key TEXT NOT NULL,
  message_preview TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS platform_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenancy_mode TEXT NOT NULL DEFAULT 'saas_multi',
  primary_merchant_id INTEGER NOT NULL DEFAULT 1,
  theme_mode TEXT NOT NULL DEFAULT 'system',
  active_theme_xml TEXT NOT NULL DEFAULT '',
  custom_css TEXT NOT NULL DEFAULT '',
  smtp_config_json TEXT NOT NULL DEFAULT '{}',
  whatsapp_config_json TEXT NOT NULL DEFAULT '{}',
  storage_config_json TEXT NOT NULL DEFAULT '{}',
  db_endpoints_json TEXT NOT NULL DEFAULT '{}',
  kyc_config_json TEXT NOT NULL DEFAULT '{}',
  blog_config_json TEXT NOT NULL DEFAULT '{}',
  payment_config_json TEXT NOT NULL DEFAULT '{}',
  ai_config_json TEXT NOT NULL DEFAULT '{}',
  analytics_config_json TEXT NOT NULL DEFAULT '{}',
  api_keys_json TEXT NOT NULL DEFAULT '[]',
  template_visibility_mode TEXT NOT NULL DEFAULT 'auto',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_uid TEXT NOT NULL,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tenant_domains (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  domain TEXT NOT NULL UNIQUE,
  is_primary INTEGER NOT NULL DEFAULT 0,
  verification_method TEXT NOT NULL DEFAULT 'cname_txt',
  verification_token TEXT NOT NULL,
  expected_target TEXT NOT NULL DEFAULT 'edge.lensastudio.id',
  dns_status TEXT NOT NULL DEFAULT 'pending',
  ssl_status TEXT NOT NULL DEFAULT 'pending',
  ssl_issuer TEXT NOT NULL DEFAULT '',
  ssl_expires_at TEXT NOT NULL DEFAULT '',
  propagation_json TEXT NOT NULL DEFAULT '{}',
  last_checked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS domain_error_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain_id INTEGER NOT NULL REFERENCES tenant_domains(id) ON DELETE CASCADE,
  domain TEXT NOT NULL,
  check_stage TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'error',
  error_code TEXT NOT NULL,
  message TEXT NOT NULL,
  remediation_hint TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blog_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant_id INTEGER,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  content TEXT NOT NULL,
  cover_url TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Studio News',
  author_uid TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_role TEXT NOT NULL DEFAULT 'admin',
  status TEXT NOT NULL DEFAULT 'published',
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blog_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  parent_id INTEGER,
  author_uid TEXT NOT NULL DEFAULT 'public',
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL DEFAULT '',
  author_role TEXT NOT NULL DEFAULT 'public',
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved',
  moderated_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blog_reactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  actor_uid TEXT NOT NULL,
  reaction_type TEXT NOT NULL DEFAULT 'like',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS blog_ratings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  actor_uid TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT 'Reader',
  rating INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_code TEXT NOT NULL UNIQUE,
  merchant_id INTEGER,
  booking_code TEXT NOT NULL DEFAULT '',
  requester_uid TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_uid TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_role TEXT NOT NULL DEFAULT 'customer',
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS kyc_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_uid TEXT NOT NULL,
  merchant_id INTEGER,
  provider TEXT NOT NULL DEFAULT 'verihubs',
  applicant_id TEXT NOT NULL,
  document_type TEXT NOT NULL DEFAULT 'ktp',
  masked_id_number TEXT NOT NULL,
  full_name TEXT NOT NULL,
  submission_mode TEXT NOT NULL DEFAULT 'sandbox',
  status TEXT NOT NULL DEFAULT 'in_review',
  risk_score INTEGER NOT NULL DEFAULT 10,
  checks_summary_json TEXT NOT NULL DEFAULT '{}',
  webhook_payload_json TEXT NOT NULL DEFAULT '{}',
  reviewed_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS storage_objects (
  key TEXT PRIMARY KEY,
  driver TEXT NOT NULL DEFAULT 'cloudflare_r2',
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size INTEGER NOT NULL DEFAULT 0,
  merchant_id INTEGER,
  booking_id INTEGER,
  visibility TEXT NOT NULL DEFAULT 'public',
  url TEXT NOT NULL DEFAULT '',
  uploaded_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS edge_kv_meta (
  meta_key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
