import React from 'react';
import {
  AppLanguage,
  BlogComment,
  BlogCommentPolicy,
  BlogPost,
  BlogRatingRecord,
  BlogReactionRecord,
  BlogReactionType,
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
  CornerDownRight,
  Heart,
  MessageSquare,
  PenSquare,
  Send,
  Shield,
  Sparkles,
  Star,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';

interface BlogAndNewsSectionProps {
  language: AppLanguage;
  posts: BlogPost[];
  comments: BlogComment[];
  reactions?: BlogReactionRecord[];
  ratings?: BlogRatingRecord[];
  initialSlug?: string;
  merchants: Merchant[];
  platformSettings: PlatformSettings;
  user: UserProfile | null;
  scopedMerchantId: number | 'all';
  onRefreshData: () => Promise<void>;
  onSignIn: () => void;
  onNavigate?: (path: string) => void;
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
  reactions = [],
  ratings = [],
  initialSlug,
  merchants,
  platformSettings,
  user,
  scopedMerchantId,
  onRefreshData,
  onSignIn,
  onNavigate,
}) => {
  const isId = language === 'id';
  const t = TRANSLATIONS[language].sections;
  const [selectedCategory, setSelectedCategory] = React.useState<string>('ALL');
  const [activePostId, setActivePostId] = React.useState<number | null>(null);
  const [composerOpen, setComposerOpen] = React.useState(false);

  // Per-browser guest identifier held in memory
  const guestClientKeyRef = React.useRef(`reader-${Math.random().toString(36).slice(2, 10)}`);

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

  // Comment & Threaded Reply Form
  const [guestName, setGuestName] = React.useState('');
  const [guestEmail, setGuestEmail] = React.useState('');
  const [commentBody, setCommentBody] = React.useState('');
  const [replyingToId, setReplyingToId] = React.useState<number | null>(null);
  const [replyText, setReplyText] = React.useState('');
  const [submittingComment, setSubmittingComment] = React.useState(false);
  const [submittingReaction, setSubmittingReaction] = React.useState('');
  const [submittingRating, setSubmittingRating] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState('');
  const [errorMessage, setErrorMessage] = React.useState('');
  const ratingSectionRef = React.useRef<HTMLDivElement | null>(null);
  const focusRatingOnOpenRef = React.useRef(false);

  React.useEffect(() => {
    if (initialSlug) {
      const matched = posts.find((p) => p.slug === initialSlug);
      if (matched) setActivePostId(matched.id);
    }
  }, [initialSlug, posts]);

  React.useEffect(() => {
    if (activePostId && focusRatingOnOpenRef.current) {
      focusRatingOnOpenRef.current = false;
      const timer = window.setTimeout(() => {
        ratingSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
      return () => window.clearTimeout(timer);
    }
  }, [activePostId]);

  const activePost = React.useMemo(
    () => posts.find((p) => p.id === activePostId) || null,
    [posts, activePostId]
  );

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

  const topLevelComments = React.useMemo(
    () => activePostComments.filter((c) => !c.parentId),
    [activePostComments]
  );

  const getRepliesForComment = React.useCallback(
    (parentId: number) => activePostComments.filter((c) => c.parentId === parentId),
    [activePostComments]
  );

  const computeRatingStats = React.useCallback(
    (postId: number) => {
      const list = ratings.filter((r) => r.postId === postId);
      const total = list.length;
      const sum = list.reduce((acc, r) => acc + r.rating, 0);
      const average = total > 0 ? sum / total : 0;
      const distribution: Record<number, number> = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
      for (const r of list) {
        const star = Math.min(5, Math.max(1, Math.round(r.rating)));
        distribution[star] = (distribution[star] || 0) + 1;
      }
      const actorKey = user?.uid || guestClientKeyRef.current;
      const myRating = list.find((r) => r.actorUid === actorKey)?.rating || 0;
      return { total, average, distribution, myRating };
    },
    [ratings, user?.uid]
  );

  const handleToggleReaction = async (postId: number, reactionType: BlogReactionType) => {
    setSubmittingReaction(`${postId}:${reactionType}`);
    setErrorMessage('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/blog/posts/${postId}/react`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          reactionType,
          clientKey: guestClientKeyRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reaction failed');
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setSubmittingReaction('');
    }
  };

  const handleSubmitRating = async (postId: number, stars: number) => {
    setSubmittingRating(true);
    setErrorMessage('');
    try {
      const token = await getFirebaseIdToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/blog/posts/${postId}/rate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          rating: stars,
          actorName: user?.fullName || guestName || 'Public Reader',
          clientKey: guestClientKeyRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Rating failed');
      setStatusMessage(
        isId ? `Rating ${stars}/5 bintang tersimpan.` : `Rated article ${stars}/5 stars.`
      );
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setSubmittingRating(false);
    }
  };

  const handlePublishArticle = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setStatusMessage('');
    setPublishing(true);
    try {
      const token = await getFirebaseIdToken();
      if (!token) {
        throw new Error(
          isId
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
        isId ? 'Artikel berhasil dipublikasikan.' : 'Article published to journal.'
      );
      await onRefreshData();
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setPublishing(false);
    }
  };

  const submitCommentPayload = async (content: string, parentId: number | null) => {
    if (!activePost || !content.trim()) return;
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
          content: content.trim(),
          parentId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Comment failed');

      if (parentId) {
        setReplyText('');
        setReplyingToId(null);
      } else {
        setCommentBody('');
      }
      setStatusMessage(
        json.comment?.status === 'pending'
          ? isId
            ? 'Komentar diterima dan menunggu persetujuan Moderator / Admin.'
            : 'Comment submitted and queued for Moderator / Admin approval.'
          : parentId
            ? isId
              ? 'Balasan komentar dipublikasikan.'
              : 'Threaded reply published.'
            : isId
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

  const handleSubmitComment = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitCommentPayload(commentBody, null);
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
      return isId ? 'Moderasi Persetujuan Staf/Admin' : 'Staff / Admin Approval Queue';
    }
    if (policy === 'sso_required') {
      return isId ? 'Wajib Login Google SSO' : 'Google SSO Sign-In Required';
    }
    return isId ? 'Terbit Instan + Moderasi Staf' : 'Instant Publish + Moderation';
  };

  const openArticle = (post: BlogPost, scrollToRating = false) => {
    setErrorMessage('');
    setStatusMessage('');
    setReplyingToId(null);
    focusRatingOnOpenRef.current = scrollToRating;
    setActivePostId(post.id);
    if (onNavigate) {
      onNavigate(`/blog/${post.slug}`);
    }
  };

  const closeArticle = () => {
    setActivePostId(null);
    setReplyingToId(null);
    if (onNavigate && initialSlug) {
      onNavigate('/blog');
    }
  };

  const categories = [
    'ALL',
    'Studio News',
    'Gear & Lighting',
    'Client Stories',
    'Platform Updates',
  ];

  const activeStats = activePost ? computeRatingStats(activePost.id) : null;

  return (
    <section
      id="blog"
      className="mx-auto max-w-[1360px] px-6 py-12 border-b border-[var(--border-hairline)]"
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
            {isId ? 'Kebijakan Komentar' : 'Comment Policy'}:{' '}
            <strong className="text-[var(--text-primary)]">
              {policyLabel(blogGovernance.defaultCommentPolicy)}
            </strong>
          </div>
          {caps.canPublishBlog && (
            <button
              type="button"
              onClick={() => setComposerOpen((v) => !v)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <PenSquare className="w-3.5 h-3.5" />
              <span>{isId ? 'Tulis Artikel Baru' : 'Write Article'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Filter Strip */}
      <div className="flex flex-wrap items-center gap-4 border-b border-[var(--border-hairline)] pb-4 mb-8 text-xs">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setSelectedCategory(cat)}
            className={`pb-1 font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              selectedCategory === cat
                ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {cat === 'ALL' ? (isId ? 'Semua Topik' : 'All Dispatches') : cat}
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
              {isId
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
              placeholder={isId ? 'Judul artikel editorial' : 'Editorial headline'}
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
                {isId ? 'Jurnal Platform Global' : 'Global Platform Journal'}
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
            placeholder={isId ? 'Ringkasan singkat (excerpt)' : 'Short summary excerpt'}
            value={newExcerpt}
            onChange={(e) => setNewExcerpt(e.target.value)}
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
          />
          <textarea
            rows={4}
            required
            placeholder={
              isId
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
              {publishing ? 'Publishing...' : isId ? 'Terbitkan Sekarang' : 'Publish Article'}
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
          const postReactions = reactions.filter((r) => r.postId === post.id);
          const stats = computeRatingStats(post.id);

          return (
            <article
              key={post.id}
              onClick={() => openArticle(post)}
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

              <div className="px-5 py-3.5 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)] font-mono-tabular">
                <div className="flex items-center gap-2.5">
                  <span>
                    {stats.total > 0 ? `${stats.average.toFixed(1)} ★ (${stats.total})` : post.authorName}
                    {' · '}
                    {postReactions.length} ♥
                  </span>
                  <span className="inline-flex items-center gap-1 text-[var(--text-primary)]">
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>{approvedCount}</span>
                    {caps.canModerateComments && pendingCount > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">
                        (+{pendingCount})
                      </span>
                    )}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openArticle(post, true);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] font-sans text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Star className="w-3 h-3 text-[var(--accent-primary)]" />
                  <span>{isId ? 'Beri Rating & Balas' : 'Rate & Reply'}</span>
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {/* Article Reader + Reactions + Play-Store Style Rating + Threaded Comments Modal */}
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
                onClick={closeArticle}
                className="p-1.5 rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[82vh] overflow-y-auto">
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

                {/* Reactions Strip */}
                <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    {(
                      [
                        { type: 'like', label: isId ? 'Suka' : 'Like', Icon: Heart },
                        { type: 'helpful', label: isId ? 'Bermanfaat' : 'Helpful', Icon: ThumbsUp },
                        { type: 'clap', label: isId ? 'Apresiasi' : 'Appreciate', Icon: Sparkles },
                      ] as const
                    ).map(({ type, label, Icon }) => {
                      const count = reactions.filter(
                        (r) => r.postId === activePost.id && r.reactionType === type
                      ).length;
                      const actorKey = user?.uid || guestClientKeyRef.current;
                      const mine = reactions.some(
                        (r) =>
                          r.postId === activePost.id &&
                          r.reactionType === type &&
                          r.actorUid === actorKey
                      );
                      return (
                        <button
                          key={type}
                          type="button"
                          disabled={submittingReaction !== ''}
                          onClick={() => handleToggleReaction(activePost.id, type)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                            mine
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)]/15 text-[var(--text-primary)] font-semibold'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span>{label}</span>
                          <span className="font-mono-tabular">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Google Play-Style 5-Star Rating Distribution & Interactive Voter */}
                {activeStats && (
                  <div
                    ref={ratingSectionRef}
                    className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 space-y-4 text-xs scroll-mt-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
                      <h3 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                        {isId
                          ? 'Penilaian Artikel (1–5 Bintang) & Diskusi Balasan'
                          : 'Article Ratings (1–5 Stars) & Replies'}
                      </h3>
                      <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {activeStats.myRating > 0
                          ? isId
                            ? `Rating Anda: ${activeStats.myRating}/5 ★`
                            : `Your rating: ${activeStats.myRating}/5 ★`
                          : isId
                            ? 'Klik bintang 1–5 untuk menilai'
                            : 'Tap 1–5 stars to rate'}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-6 items-center">
                    <div className="sm:col-span-4 space-y-1.5 text-center sm:text-left">
                      <div className="font-mono-tabular text-4xl font-bold text-[var(--text-primary)]">
                        {activeStats.total > 0 ? activeStats.average.toFixed(1) : '—'}
                      </div>
                      <div className="flex items-center justify-center sm:justify-start gap-0.5 text-[var(--accent-primary)]">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <Star
                            key={star}
                            className={`w-3.5 h-3.5 ${
                              activeStats.average >= star - 0.3
                                ? 'fill-current'
                                : 'opacity-30'
                            }`}
                          />
                        ))}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {activeStats.total} {isId ? 'penilaian pembaca' : 'reader ratings'}
                      </div>
                    </div>

                    <div className="sm:col-span-5 space-y-1.5">
                      {[5, 4, 3, 2, 1].map((star) => {
                        const count = activeStats.distribution[star] || 0;
                        const pct =
                          activeStats.total > 0
                            ? Math.round((count / activeStats.total) * 100)
                            : 0;
                        return (
                          <div key={star} className="flex items-center gap-2 font-mono-tabular text-[11px]">
                            <span className="w-3 text-right text-[var(--text-muted)]">{star}</span>
                            <div className="flex-1 h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                              <div
                                className="h-full bg-[var(--accent-primary)] transition-all duration-300"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <span className="w-6 text-right text-[var(--text-muted)]">{count}</span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="sm:col-span-3 space-y-2 border-t sm:border-t-0 sm:border-l border-[var(--border-hairline)] pt-3 sm:pt-0 sm:pl-4">
                      <div className="font-medium text-[var(--text-primary)]">
                        {isId ? 'Beri Rating Artikel' : 'Rate this article'}
                      </div>
                      <div className="flex items-center gap-1">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            disabled={submittingRating}
                            aria-label={`Rate ${star} stars`}
                            onClick={() => handleSubmitRating(activePost.id, star)}
                            className={`p-1 rounded border cursor-pointer transition-colors ${
                              activeStats.myRating >= star
                                ? 'border-[var(--accent-primary)] text-[var(--accent-primary)]'
                                : 'border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--accent-primary)]'
                            }`}
                          >
                            <Star className="w-3.5 h-3.5 fill-current" />
                          </button>
                        ))}
                      </div>
                    </div>
                    </div>
                  </div>
                )}

                {/* Threaded Comments Section (Public + Role Replies) */}
                <div className="border-t border-[var(--border-hairline)] pt-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-base font-semibold">
                      {isId ? 'Diskusi & Balasan Berjenjang' : 'Threaded Discussion'} (
                      {activePostComments.length})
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
                          {isId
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
                            placeholder={isId ? 'Nama Anda' : 'Your Name'}
                            value={guestName}
                            onChange={(e) => setGuestName(e.target.value)}
                            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2"
                          />
                          <input
                            type="email"
                            placeholder={isId ? 'Email (opsional)' : 'Email (optional)'}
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
                              ? isId
                                ? 'Tulis komentar (ditinjau staf sebelum tampil)...'
                                : 'Write a comment (queued for moderator approval)...'
                              : isId
                                ? 'Tulis komentar atau pertanyaan Anda...'
                                : 'Add a comment or question...'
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
                          <span>{submittingComment ? '...' : isId ? 'Kirim' : 'Post'}</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Threaded Comment List */}
                  <div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
                    {topLevelComments.length === 0 ? (
                      <p className="py-4 text-xs text-[var(--text-muted)]">
                        {isId ? 'Belum ada komentar pada artikel ini.' : 'No comments yet.'}
                      </p>
                    ) : (
                      topLevelComments.map((c) => {
                        const replies = getRepliesForComment(c.id);
                        return (
                          <div key={c.id} className="py-4 space-y-3 text-xs">
                            <div className="space-y-1.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                  <strong className="text-[var(--text-primary)]">{c.authorName}</strong>
                                  {' · '}
                                  <span>{c.authorRole}</span>
                                  {' · '}
                                  <span>{new Date(c.createdAt).toLocaleString()}</span>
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

                                <div className="flex items-center gap-1.5">
                                  {(resolvePostPolicy(activePost) !== 'sso_required' || Boolean(user)) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setReplyingToId(replyingToId === c.id ? null : c.id);
                                        setReplyText('');
                                      }}
                                      className="flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] hover:bg-[var(--bg-subtle)] cursor-pointer whitespace-nowrap shrink-0"
                                    >
                                      <CornerDownRight className="w-3 h-3" />
                                      <span>{isId ? 'Balas' : 'Reply'}</span>
                                    </button>
                                  )}
                                  {caps.canModerateComments && (
                                    <>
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
                                    </>
                                  )}
                                </div>
                              </div>
                              <p className="text-sm text-[var(--text-primary)]">{c.content}</p>
                            </div>

                            {/* Inline Threaded Reply Input */}
                            {replyingToId === c.id && (
                              <form
                                onSubmit={async (e) => {
                                  e.preventDefault();
                                  await submitCommentPayload(replyText, c.id);
                                }}
                                className="ml-6 flex gap-2"
                              >
                                <input
                                  type="text"
                                  required
                                  autoFocus
                                  placeholder={
                                    user
                                      ? `${user.fullName} (${user.role}) ${isId ? 'membalas...' : 'replying...'}`
                                      : isId
                                        ? `Balas komentar ${c.authorName}...`
                                        : `Reply to ${c.authorName}...`
                                  }
                                  value={replyText}
                                  onChange={(e) => setReplyText(e.target.value)}
                                  className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5"
                                />
                                <button
                                  type="submit"
                                  disabled={submittingComment}
                                  className="px-3 py-1.5 rounded-lg bg-[var(--accent-primary)] text-[var(--accent-foreground)] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  {isId ? 'Kirim Balasan' : 'Post Reply'}
                                </button>
                              </form>
                            )}

                            {/* Indented Child Replies */}
                            {replies.length > 0 && (
                              <div className="ml-6 space-y-2.5 pt-1">
                                {replies.map((rep) => (
                                  <div
                                    key={rep.id}
                                    className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-1"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                      <span>
                                        <CornerDownRight className="inline w-3 h-3 mr-1" />
                                        <strong className="text-[var(--text-primary)]">
                                          {rep.authorName}
                                        </strong>{' '}
                                        · {rep.authorRole} · {new Date(rep.createdAt).toLocaleString()}
                                      </span>
                                      {caps.canModerateComments && (
                                        <button
                                          type="button"
                                          onClick={() => handleDeleteComment(rep.id)}
                                          className="text-red-600 hover:underline cursor-pointer"
                                        >
                                          Delete
                                        </button>
                                      )}
                                    </div>
                                    <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                                      {rep.content}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })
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
