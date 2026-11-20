import React from 'react';
import {
  AppLanguage,
  BlogComment,
  BlogCommentPolicy,
  BlogPost,
  Merchant,
  PlatformSettings,
  UserProfile,
} from '../types/platform.ts';
import { TRANSLATIONS } from '../i18n/translations.ts';
import { getRoleCapabilities } from '../lib/rbac.ts';
import { getFirebaseIdToken } from '../lib/firebase.ts';
import { ResilientPhoto } from './PortfolioLightbox.tsx';
import {
  BookOpen,
  Check,
  MessageSquare,
  PenSquare,
  Send,
  Shield,
  Trash2,
  X,
} from 'lucide-react';

interface BlogAndNewsSectionProps {
  language: AppLanguage;
  posts: BlogPost[];
  comments: BlogComment[];
  merchants: Merchant[];
  platformSettings: PlatformSettings;
  user: UserProfile | null;
  scopedMerchantId: number | 'all';
  onRefreshData: () => Promise<void>;
  onSignIn: () => void;
}

function parseBlogConfigClient(rawJson?: string): {
  defaultCommentPolicy: BlogCommentPolicy;
  tenantOverrides: Record<string, BlogCommentPolicy>;
} {
  try {
    const parsed = JSON.parse(rawJson || '{}');
    return {
      defaultCommentPolicy: parsed.defaultCommentPolicy || 'instant_publish',
      tenantOverrides: parsed.tenantOverrides || {},
    };
  } catch {
    return { defaultCommentPolicy: 'instant_publish', tenantOverrides: {} };
  }
}

export const BlogAndNewsSection: React.FC<BlogAndNewsSectionProps> = ({
  language,
  posts,
  comments,
  merchants,
  platformSettings,
  user,
  scopedMerchantId,
  onRefreshData,
  onSignIn,
}) => {
  const t = TRANSLATIONS[language].sections;
  const [selectedCategory, setSelectedCategory] = React.useState<string>('ALL');
  const [activePost, setActivePost] = React.useState<BlogPost | null>(null);
  const [composerOpen, setComposerOpen] = React.useState(false);

  // Publish Post Form
  const [newTitle, setNewTitle] = React.useState('');
  const [newCategory, setNewCategory] =
    React.useState<BlogPost['category']>('Studio News');
  const [newMerchantId, setNewMerchantId] = React.useState<string>('');
  const [newExcerpt, setNewExcerpt] = React.useState('');
  const [newContent, setNewContent] = React.useState('');
  const [newCoverUrl, setNewCoverUrl] = React.useState(
    '/src/assets/images/blog_lighting_editorial_1795162239941.jpg'
  );
  const [publishing, setPublishing] = React.useState(false);

  // Public / Member Comment Form
  const [guestName, setGuestName] = React.useState('');
  const [guestEmail, setGuestEmail] = React.useState('');
  const [commentBody, setCommentBody] = React.useState('');
  const [submittingComment, setSubmittingComment] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState('');
  const [errorMessage, setErrorMessage] = React.useState('');

  // Quick Governance Controls inside Editorial Reader / Header
  const blogGovernance = React.useMemo(
    () => parseBlogConfigClient(platformSettings.blogConfigJson),
    [platformSettings.blogConfigJson]
  );

  const caps = getRoleCapabilities(user?.role || 'public', user?.staffDepartment || '');

  const visiblePosts = React.useMemo(() => {
    return posts.filter((p) => {
      if (p.status !== 'published' && !caps.canPublishBlog) return false;
      if (
        scopedMerchantId !== 'all' &&
        p.merchantId !== null &&
        p.merchantId !== undefined &&
        p.merchantId !== scopedMerchantId
      ) {
        return false;
      }
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      return true;
    });
  }, [posts, selectedCategory, scopedMerchantId, caps.canPublishBlog]);

  const resolvePostPolicy = (post: BlogPost): BlogCommentPolicy => {
    if (post.merchantId && blogGovernance.tenantOverrides[String(post.merchantId)]) {
      return blogGovernance.tenantOverrides[String(post.merchantId)];
    }
    return blogGovernance.defaultCommentPolicy;
  };

  const activePostComments = React.useMemo(() => {
    if (!activePost) return [];
    return comments.filter((c) => {
      if (c.postId !== activePost.id) return false;
      if (c.status === 'approved') return true;
      return caps.canModerateComments || (user && c.authorUid === user.uid);
    });
  }, [activePost, comments, caps.canModerateComments, user]);

  const handlePublishArticle = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setStatusMessage('');
    setPublishing(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error(
          language === 'id'
            ? 'Silakan login terlebih dahulu untuk menerbitkan artikel.'
            : 'Please sign in first to publish an editorial article.'
        );
      }
      const res = await fetch('/api/blog/posts', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: newTitle,
          category: newCategory,
          merchantId: newMerchantId ? Number(newMerchantId) : null,
          excerpt: newExcerpt,
          content: newContent,
          coverUrl: newCoverUrl,
          status: 'published',
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to publish');
      setNewTitle('');
      setNewExcerpt('');
      setNewContent('');
      setComposerOpen(false);
      setStatusMessage(
        language === 'id' ? 'Artikel berhasil dipublikasikan.' : 'Article published to journal.'
      );
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setPublishing(false);
    }
  };

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePost) return;
    setErrorMessage('');
    setStatusMessage('');
    setSubmittingComment(true);
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch(`/api/blog/posts/${activePost.id}/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          authorName: user?.fullName || guestName || 'Public Reader',
          authorEmail: user?.email || guestEmail,
          content: commentBody,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Comment failed');

      setCommentBody('');
      setStatusMessage(
        json.comment?.status === 'pending'
          ? language === 'id'
            ? 'Komentar diterima dan menunggu persetujuan Moderator / Admin.'
            : 'Comment submitted and queued for Moderator / Admin approval.'
          : language === 'id'
            ? 'Komentar berhasil dipublikasikan.'
            : 'Comment published.'
      );
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleModerateComment = async (commentId: number, status: 'approved' | 'rejected') => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in required');
      const res = await fetch(`/api/blog/comments/${commentId}/moderate`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Moderation failed');
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const handleDeleteComment = async (commentId: number) => {
    try {
      const token = await getFirebaseIdToken();
      if (!token) throw new Error('Sign in required');
      const res = await fetch(`/api/blog/comments/${commentId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Delete failed');
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const policyLabel = (policy: BlogCommentPolicy) => {
    if (policy === 'approval_required') {
      return language === 'id' ? 'Moderasi Persetujuan Staf/Admin' : 'Staff / Admin Approval Queue';
    }
    if (policy === 'sso_required') {
      return language === 'id' ? 'Wajib Login Google SSO' : 'Google SSO Sign-In Required';
    }
    return language === 'id' ? 'Terbit Instan + Moderasi Staf' : 'Instant Publish + Moderation';
  };

  const categories = [
    'ALL',
    'Studio News',
    'Gear & Lighting',
    'Client Stories',
    'Platform Updates',
  ];

  return (
    <section
      id="blog"
      className="mx-auto max-w-[1360px] px-6 py-16 border-b border-[var(--border-hairline)]"
    >
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-8">
        <div>
          <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)]">
            {t.blogTitle}
          </h2>
          <p className="mt-2 text-sm text-[var(--text-muted)] max-w-2xl">{t.blogSub}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="font-mono-tabular text-[var(--text-muted)]">
            {language === 'id' ? 'Kebijakan Komentar' : 'Comment Policy'}:{' '}
            <strong className="text-[var(--text-primary)]">
              {policyLabel(blogGovernance.defaultCommentPolicy)}
            </strong>
          </div>
          {caps.canPublishBlog && (
            <button
              type="button"
              onClick={() => setComposerOpen((v) => !v)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
            >
              <PenSquare className="w-3.5 h-3.5" />
              <span>{language === 'id' ? 'Tulis Artikel Baru' : 'Write Article'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Filter Strip (Hairline Tabs, Zero Pills) */}
      <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border-hairline)] pb-4 mb-8 text-xs">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setSelectedCategory(cat)}
            className={`pb-1 font-medium transition-colors cursor-pointer ${
              selectedCategory === cat
                ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {cat === 'ALL' ? (language === 'id' ? 'Semua Topik' : 'All Dispatches') : cat}
          </button>
        ))}
      </div>

      {statusMessage && (
        <div className="mb-6 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="mb-6 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {errorMessage}
        </div>
      )}

      {/* Editorial Publisher Composer */}
      {composerOpen && caps.canPublishBlog && (
        <form
          onSubmit={handlePublishArticle}
          className="mb-10 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-hairline)] pb-3">
            <h3 className="font-display text-sm font-semibold">
              {language === 'id'
                ? 'Publikasikan Artikel Jurnal / Berita Studio'
                : 'Publish Studio Journal / News Dispatch'}
            </h3>
            <button
              type="button"
              onClick={() => setComposerOpen(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <input
              type="text"
              required
              placeholder={language === 'id' ? 'Judul artikel editorial' : 'Editorial headline'}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              className="md:col-span-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            />
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as BlogPost['category'])}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="Studio News">Studio News</option>
              <option value="Gear & Lighting">Gear & Lighting</option>
              <option value="Client Stories">Client Stories</option>
              <option value="Platform Updates">Platform Updates</option>
            </select>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <select
              value={newMerchantId}
              onChange={(e) => setNewMerchantId(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
            >
              <option value="">
                {language === 'id' ? 'Jurnal Platform Global' : 'Global Platform Journal'}
              </option>
              {merchants.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.studioName} ({m.city})
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Cover Image URL"
              value={newCoverUrl}
              onChange={(e) => setNewCoverUrl(e.target.value)}
              className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 font-mono-tabular"
            />
          </div>
          <input
            type="text"
            placeholder={language === 'id' ? 'Ringkasan singkat (excerpt)' : 'Short summary excerpt'}
            value={newExcerpt}
            onChange={(e) => setNewExcerpt(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <textarea
            rows={4}
            required
            placeholder={
              language === 'id'
                ? 'Tulis konten lengkap (dukung paragraf terpisah baris baru)...'
                : 'Write complete essay or studio announcement...'
            }
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={publishing}
              className="px-5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
            >
              {publishing
                ? 'Publishing...'
                : language === 'id'
                  ? 'Terbitkan Sekarang'
                  : 'Publish Article'}
            </button>
          </div>
        </form>
      )}

      {/* Articles Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {visiblePosts.map((post) => {
          const studio = merchants.find((m) => m.id === post.merchantId);
          const approvedCount = comments.filter(
            (c) => c.postId === post.id && c.status === 'approved'
          ).length;
          const pendingCount = comments.filter(
            (c) => c.postId === post.id && c.status === 'pending'
          ).length;

          return (
            <article
              key={post.id}
              onClick={() => {
                setErrorMessage('');
                setStatusMessage('');
                setActivePost(post);
              }}
              className="group rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden flex flex-col justify-between cursor-pointer hover:border-[var(--accent-primary)] transition-colors"
            >
              <div>
                <div className="h-52 overflow-hidden border-b border-[var(--border-hairline)]">
                  <ResilientPhoto
                    src={post.coverUrl}
                    alt={post.title}
                    className="h-full w-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                  />
                </div>
                <div className="p-5 space-y-2.5">
                  <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {post.category} · {studio?.studioName || 'LensaStudio'} ·{' '}
                    {new Date(post.publishedAt).toLocaleDateString()}
                  </div>
                  <h3 className="font-editorial text-xl font-semibold text-[var(--text-primary)] leading-snug">
                    {post.title}
                  </h3>
                  <p className="text-xs text-[var(--text-muted)] leading-relaxed line-clamp-3">
                    {post.excerpt}
                  </p>
                </div>
              </div>

              <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex items-center justify-between text-xs text-[var(--text-muted)] font-mono-tabular">
                <span>
                  {post.authorName} · {post.authorRole}
                </span>
                <span className="flex items-center gap-1.5 text-[var(--text-primary)]">
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>{approvedCount}</span>
                  {caps.canModerateComments && pendingCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400">
                      (+{pendingCount} pending)
                    </span>
                  )}
                </span>
              </div>
            </article>
          );
        })}
      </div>

      {/* Article Reader & Public Comments Modal */}
      {activePost && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
        >
          <div className="my-8 w-full max-w-3xl rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-hairline)]">
              <div className="flex items-center gap-2 font-mono-tabular text-xs text-[var(--text-muted)]">
                <BookOpen className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>
                  {activePost.category} · {new Date(activePost.publishedAt).toLocaleDateString()}
                </span>
              </div>
              <button
                type="button"
                aria-label="Close article"
                onClick={() => setActivePost(null)}
                className="p-1.5 rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[80vh] overflow-y-auto">
              <div className="h-64 overflow-hidden border-b border-[var(--border-hairline)]">
                <ResilientPhoto
                  src={activePost.coverUrl}
                  alt={activePost.title}
                  className="h-full w-full object-cover"
                />
              </div>

              <div className="p-6 sm:p-8 space-y-6">
                <div className="space-y-2 border-b border-[var(--border-hairline)] pb-5">
                  <h2 className="font-editorial text-3xl font-semibold text-[var(--text-primary)] leading-tight">
                    {activePost.title}
                  </h2>
                  <p className="text-xs font-mono-tabular text-[var(--text-muted)]">
                    By {activePost.authorName} ({activePost.authorRole})
                  </p>
                </div>

                <div className="space-y-4 text-sm text-[var(--text-primary)] leading-relaxed">
                  {activePost.content.split('\n\n').map((para, idx) => (
                    <p key={idx}>{para}</p>
                  ))}
                </div>

                {/* Configurable 3-Mode Public Comments Section */}
                <div className="border-t border-[var(--border-hairline)] pt-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-base font-semibold">
                      {language === 'id' ? 'Diskusi & Komentar Pembaca' : 'Reader Discussion'}
                    </h3>
                    <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                      Mode: {policyLabel(resolvePostPolicy(activePost))}
                    </span>
                  </div>

                  {statusMessage && (
                    <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                      {statusMessage}
                    </div>
                  )}
                  {errorMessage && (
                    <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                      {errorMessage}
                    </div>
                  )}

                  {resolvePostPolicy(activePost) === 'sso_required' && !user ? (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                      <div className="flex items-center gap-2 text-[var(--text-primary)]">
                        <Shield className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                        <span>
                          {language === 'id'
                            ? 'Studio ini mewajibkan login Google SSO untuk mengirim komentar publik.'
                            : 'This studio requires Google SSO sign-in before posting public comments.'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={onSignIn}
                        className="px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer"
                      >
                        Sign in with Google
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmitComment} className="space-y-3 text-xs">
                      {!user && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            required
                            placeholder={language === 'id' ? 'Nama Anda' : 'Your Name'}
                            value={guestName}
                            onChange={(e) => setGuestName(e.target.value)}
                            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                          />
                          <input
                            type="email"
                            placeholder={language === 'id' ? 'Email (opsional)' : 'Email (optional)'}
                            value={guestEmail}
                            onChange={(e) => setGuestEmail(e.target.value)}
                            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                          />
                        </div>
                      )}
                      <div className="flex gap-2">
                        <input
                          type="text"
                          required
                          placeholder={
                            resolvePostPolicy(activePost) === 'approval_required'
                              ? language === 'id'
                                ? 'Tulis komentar (ditinjau staf sebelum tampil)...'
                                : 'Write a comment (queued for moderator approval)...'
                              : language === 'id'
                                ? 'Tulis komentar Anda...'
                                : 'Add to the discussion...'
                          }
                          value={commentBody}
                          onChange={(e) => setCommentBody(e.target.value)}
                          className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                        />
                        <button
                          type="submit"
                          disabled={submittingComment}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer shrink-0"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{submittingComment ? '...' : language === 'id' ? 'Kirim' : 'Post'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Comment List with Moderator Controls */}
                  <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                    {activePostComments.length === 0 ? (
                      <p className="py-4 text-xs text-[var(--text-muted)]">
                        {language === 'id' ? 'Belum ada komentar pada artikel ini.' : 'No comments yet.'}
                      </p>
                    ) : (
                      activePostComments.map((c) => (
                        <div key={c.id} className="py-3.5 space-y-1.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                              <strong className="text-[var(--text-primary)]">{c.authorName}</strong> ·{' '}
                              {c.authorRole} · {new Date(c.createdAt).toLocaleString()}
                              {c.status !== 'approved' && (
                                <span
                                  className={`ml-2 font-semibold uppercase ${
                                    c.status === 'pending'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-red-600 dark:text-red-400'
                                  }`}
                                >
                                  [{c.status}]
                                </span>
                              )}
                            </div>

                            {caps.canModerateComments && (
                              <div className="flex items-center gap-1.5">
                                {c.status !== 'approved' && (
                                  <button
                                    type="button"
                                    onClick={() => handleModerateComment(c.id, 'approved')}
                                    className="flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 cursor-pointer"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleDeleteComment(c.id)}
                                  className="flex items-center gap-1 px-2 py-1 rounded border border-red-500/40 text-red-700 dark:text-red-300 hover:bg-red-500/10 cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete</span>
                                </button>
                              </div>
                            )}
                          </div>
                          <p className="text-sm text-[var(--text-primary)]">{c.content}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
