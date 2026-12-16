import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Edit3,
  Headphones,
  ImagePlus,
  Loader2,
  LogOut,
  Radio,
  Search,
  Sparkles,
  Trash2,
  User,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useSocial, type SocialProfile, type SocialUser } from '../context/SocialContext';
import { useCatalogNav } from '../context/CatalogNavContext';
import { useFollowedArtists } from '../hooks/useFollowedArtists';
import { useYuma } from '../context/YumaContext';
import { CatalogArt } from '../components/CatalogViews';
import { RoleBadge } from '../components/RoleBadge';
import { DiscordLogo } from '../components/BrandIcons';

interface ProfileScreenProps {
  /** Omit to show the signed-in user's own profile & friends hub. */
  username?: string;
}

export const ProfileScreen: React.FC<ProfileScreenProps> = ({ username }) => {
  const {
    me,
    loading: meLoading,
    signingIn,
    authError,
    friends,
    listenAlongTarget,
    signInWithDiscord,
    signOut,
    updateProfile,
    uploadAvatar,
    uploadBanner,
    removeBanner,
    searchUsers,
    fetchProfile,
    setFollowUser,
    startListenAlong,
    stopListenAlong,
  } = useSocial();
  const { openArtist, openProfile, setTitle } = useCatalogNav();
  const { followedArtists } = useFollowedArtists();
  const { showToast } = useYuma();

  const viewingOther = Boolean(username && (!me || username.toLowerCase() !== me.username.toLowerCase()));
  const [profile, setProfile] = useState<SocialProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);

  // Edit own profile state
  const [editing, setEditing] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [bio, setBio] = useState('');
  const [showListening, setShowListening] = useState(true);
  const [allowListenAlong, setAllowListenAlong] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [uploadingBanner, setUploadingBanner] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bannerInputRef = useRef<HTMLInputElement | null>(null);

  // Find friends search
  const [friendQuery, setFriendQuery] = useState('');
  const [friendResults, setFriendResults] = useState<SocialUser[]>([]);
  const [searchingFriends, setSearchingFriends] = useState(false);

  useEffect(() => {
    if (!username) return;
    let cancelled = false;
    setProfileLoading(true);
    void fetchProfile(username)
      .then((p) => {
        if (cancelled) return;
        setProfile(p);
        if (p) setTitle(p.displayName);
      })
      .finally(() => {
        if (!cancelled) setProfileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [username, fetchProfile, setTitle]);

  useEffect(() => {
    if (!me) return;
    setDisplayName(me.displayName);
    setHandle(me.username);
    setBio(me.bio);
    setShowListening(me.showListening);
    setAllowListenAlong(me.allowListenAlong);
  }, [me]);

  useEffect(() => {
    const q = friendQuery.trim();
    if (q.length < 2) {
      setFriendResults([]);
      return;
    }
    const id = window.setTimeout(() => {
      setSearchingFriends(true);
      void searchUsers(q)
        .then(setFriendResults)
        .finally(() => setSearchingFriends(false));
    }, 250);
    return () => window.clearTimeout(id);
  }, [friendQuery, searchUsers]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    const res = await updateProfile({
      displayName: displayName.trim(),
      username: handle.trim().toLowerCase(),
      bio: bio.trim(),
      showListening,
      allowListenAlong,
    });
    setSaving(false);
    if (!res.ok) {
      setSaveError(res.error || 'Could not save profile');
      return;
    }
    setEditing(false);
    showToast('Profile saved');
  };

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingAvatar(true);
    const res = await uploadAvatar(file);
    setUploadingAvatar(false);
    if (!res.ok) showToast(res.error || 'Could not upload avatar');
    else showToast('Profile picture updated');
  };

  const handleBannerFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingBanner(true);
    const res = await uploadBanner(file);
    setUploadingBanner(false);
    if (!res.ok) showToast(res.error || 'Could not upload banner');
    else showToast('Profile banner updated');
  };

  const handleToggleFollow = async () => {
    if (!profile || followBusy) return;
    if (!me) {
      void signInWithDiscord();
      return;
    }
    setFollowBusy(true);
    const next = !profile.isFollowing;
    const ok = await setFollowUser(profile.username, next);
    setFollowBusy(false);
    if (ok) {
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              isFollowing: next,
              followers: Math.max(0, prev.followers + (next ? 1 : -1)),
            }
          : prev,
      );
      showToast(next ? `Following ${profile.displayName}` : `Unfollowed ${profile.displayName}`);
    }
  };

  // --- Viewing another user's public profile ---
  if (viewingOther) {
    if (profileLoading) {
      return (
        <div className="py-24 flex items-center justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-cyan-300" />
        </div>
      );
    }
    if (!profile) {
      return (
        <div className="py-20 text-center space-y-2">
          <p className="font-display text-xl font-bold text-white">Profile not found</p>
          <p className="text-sm text-white/55">@{username} doesn&apos;t exist on Cyanide.</p>
        </div>
      );
    }

    const isListeningAlong = listenAlongTarget?.username === profile.username;

    return (
      <div className="space-y-8 pb-12 animate-fade-up">
        <section className="relative rounded-3xl overflow-hidden bg-gradient-to-br from-cyan-500/20 via-indigo-500/15 to-black/40 border border-white/10">
          {profile.bannerUrl && (
            <div className="relative h-44 sm:h-56 w-full overflow-hidden">
              <img
                src={profile.bannerUrl}
                alt=""
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0c0c11] via-[#0c0c11]/35 to-transparent" />
            </div>
          )}
          <div className={`p-6 sm:p-8 ${profile.bannerUrl ? '-mt-16 relative z-10' : ''}`}>
          <div className="flex flex-col sm:flex-row sm:items-end gap-6">
            <div className="w-32 h-32 sm:w-40 sm:h-40 rounded-full overflow-hidden bg-[#0c0c11] ring-4 ring-[#0c0c11] shadow-2xl shrink-0 flex items-center justify-center">
              {profile.avatarUrl ? (
                <img src={profile.avatarUrl} alt={profile.displayName} className="w-full h-full object-cover" />
              ) : (
                <User className="w-16 h-16 text-white/40" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-xs font-semibold uppercase tracking-widest text-white/60">Profile</p>
                <RoleBadge role={profile.role ?? null} />
              </div>
              <h1 className="font-display text-4xl sm:text-5xl font-extrabold text-white truncate">
                {profile.displayName}
              </h1>
              <p className="text-sm text-white/65">
                @{profile.username} · <span className="text-white font-semibold">{profile.followers}</span> followers ·{' '}
                <span className="text-white font-semibold">{profile.following}</span> following
                {profile.followsYou && (
                  <span className="ml-2 px-2 py-0.5 rounded-full bg-white/10 text-[11px] text-white/80">
                    Follows you
                  </span>
                )}
              </p>
              {profile.bio && <p className="text-sm text-white/80 max-w-2xl leading-relaxed pt-1">{profile.bio}</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-6">
            <button
              type="button"
              onClick={handleToggleFollow}
              disabled={followBusy}
              className={profile.isFollowing ? 'btn-ghost h-10 px-5' : 'btn-primary h-10 px-5'}
            >
              {profile.isFollowing ? <UserCheck className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
              {profile.isFollowing ? 'Following' : 'Follow'}
            </button>

            {profile.nowPlaying && profile.allowListenAlong && (
              <button
                type="button"
                onClick={() =>
                  isListeningAlong
                    ? stopListenAlong()
                    : startListenAlong({
                        username: profile.username,
                        displayName: profile.displayName,
                        avatarUrl: profile.avatarUrl,
                      })
                }
                className={`h-10 px-5 rounded-full text-sm font-semibold flex items-center gap-2 transition active:scale-95 ${
                  isListeningAlong
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40 hover:bg-rose-500/30'
                    : 'bg-emerald-400 text-black hover:bg-emerald-300 shadow-lg'
                }`}
              >
                <Headphones className="w-4 h-4" />
                {isListeningAlong ? 'Leave Listen Along' : 'Listen Along'}
              </button>
            )}
          </div>
          </div>
        </section>

        {profile.nowPlaying && (
          <section className="surface-card rounded-2xl p-4 flex items-center gap-4">
            <CatalogArt
              src={profile.nowPlaying.artworkUrl ?? undefined}
              alt={profile.nowPlaying.title}
              className="w-16 h-16 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" />
                {profile.nowPlaying.isPlaying ? 'Listening now' : 'Recently paused'}
              </p>
              <p className="text-base font-bold text-white truncate">{profile.nowPlaying.title}</p>
              <p className="text-xs text-white/60 truncate">{profile.nowPlaying.artist}</p>
            </div>
          </section>
        )}

        {profile.artists.length > 0 && (
          <section className="space-y-4">
            <h2 className="section-title">Followed artists</h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
              {profile.artists.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => openArtist(a.id)}
                  className="surface-card rounded-2xl p-4 card-lift text-left space-y-3"
                >
                  <CatalogArt src={a.artworkUrl ?? undefined} alt={a.name} round className="w-full aspect-square" />
                  <p className="text-sm font-bold text-white truncate">{a.name}</p>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    );
  }

  // --- Own profile (not signed in) ---
  if (meLoading) {
    return (
      <div className="py-24 flex items-center justify-center">
        <Loader2 className="w-7 h-7 animate-spin text-cyan-300" />
      </div>
    );
  }

  if (!me) {
    return (
      <div className="max-w-xl mx-auto py-16 text-center space-y-6 animate-fade-up">
        <div className="w-20 h-20 rounded-full bg-signature mx-auto flex items-center justify-center shadow-2xl">
          <Users className="w-9 h-9 text-black" />
        </div>
        <div className="space-y-2">
          <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-white">Your Cyanide Profile</h1>
          <p className="text-sm text-white/65 leading-relaxed">
            Create a profile with a custom bio and picture, follow friends and artists, see what people are listening to, and jump into Listen Along sessions.
          </p>
        </div>
        {authError && (
          <p className="text-xs text-amber-200 bg-amber-500/15 border border-amber-400/30 rounded-xl px-4 py-2.5">
            {authError}
          </p>
        )}
        <button
          type="button"
          onClick={() => void signInWithDiscord()}
          disabled={signingIn}
          className="h-12 px-7 rounded-full bg-[#5865F2] hover:bg-[#4752C4] text-white font-bold text-sm flex items-center gap-2.5 mx-auto shadow-lg transition active:scale-95 disabled:opacity-50"
        >
          {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <DiscordLogo className="w-5 h-5" />}
          {signingIn ? 'Opening Discord…' : 'Sign in with Discord'}
        </button>
      </div>
    );
  }

  // --- Own profile (signed in) ---
  return (
    <div className="space-y-8 pb-12 animate-fade-up">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={handleAvatarFile}
      />
      <input
        ref={bannerInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        onChange={handleBannerFile}
      />

      {/* Profile Hero */}
      <section className="relative rounded-3xl overflow-hidden bg-gradient-to-br from-cyan-500/20 via-violet-500/15 to-black/40 border border-white/10">
        {/* Banner (Owner / Staff Early Access — supports static PNG/JPG/WebP and animated GIF/WebP) */}
        {(me.hasBannerAccess || me.bannerUrl) && (
          <div className="relative h-44 sm:h-56 w-full overflow-hidden bg-gradient-to-r from-cyan-500/25 via-indigo-500/25 to-violet-500/25">
            {me.bannerUrl && (
              <img
                src={me.bannerUrl}
                alt="Profile banner"
                className="w-full h-full object-cover"
              />
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-[#0c0c11] via-[#0c0c11]/30 to-transparent" />

            {/* Top-right Early Access badge + upload controls */}
            {me.hasBannerAccess && (
              <div className="absolute top-3.5 right-3.5 flex items-center gap-2 z-10">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/65 backdrop-blur-md border border-cyan-300/40 text-[11px] font-bold text-cyan-200 shadow-lg">
                  <Sparkles className="w-3 h-3 text-cyan-300" />
                  Early Access
                </span>
                <button
                  type="button"
                  onClick={() => bannerInputRef.current?.click()}
                  disabled={uploadingBanner}
                  className="h-7 px-3 rounded-full bg-black/65 hover:bg-black/85 backdrop-blur-md border border-white/20 text-[11px] font-semibold text-white flex items-center gap-1.5 transition"
                  title="Upload static or animated banner (PNG, JPG, WebP, GIF up to 8 MB)"
                >
                  {uploadingBanner ? <Loader2 className="w-3 h-3 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
                  {uploadingBanner ? 'Uploading…' : me.bannerUrl ? 'Change banner' : 'Add banner'}
                </button>
                {me.bannerUrl && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await removeBanner();
                      if (res.ok) showToast('Banner removed');
                    }}
                    className="w-7 h-7 rounded-full bg-black/65 hover:bg-red-500/80 backdrop-blur-md border border-white/20 text-white/80 hover:text-white flex items-center justify-center transition"
                    title="Remove banner"
                    aria-label="Remove banner"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div className={`p-6 sm:p-8 ${me.hasBannerAccess || me.bannerUrl ? '-mt-16 relative z-10' : ''}`}>
        <div className="flex flex-col sm:flex-row sm:items-end gap-6">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadingAvatar}
            className="group relative w-32 h-32 sm:w-40 sm:h-40 rounded-full overflow-hidden bg-[#0c0c11] ring-4 ring-[#0c0c11] shadow-2xl shrink-0 flex items-center justify-center"
            title="Change profile picture"
          >
            {me.avatarUrl ? (
              <img src={me.avatarUrl} alt={me.displayName} className="w-full h-full object-cover" />
            ) : (
              <User className="w-16 h-16 text-white/40" />
            )}
            <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-1 text-white text-xs font-semibold">
              {uploadingAvatar ? <Loader2 className="w-6 h-6 animate-spin" /> : <Camera className="w-6 h-6" />}
              <span>{uploadingAvatar ? 'Uploading…' : 'Change photo'}</span>
            </div>
          </button>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-xs font-semibold uppercase tracking-widest text-white/60">Your Profile</p>
              <RoleBadge role={me.role ?? null} />
            </div>
            <h1 className="font-display text-4xl sm:text-5xl font-extrabold text-white truncate">{me.displayName}</h1>
            <p className="text-sm text-white/65">
              @{me.username} · <span className="text-white font-semibold">{me.followers}</span> followers ·{' '}
              <span className="text-white font-semibold">{me.following}</span> following
            </p>
            {me.bio ? (
              <p className="text-sm text-white/80 max-w-2xl leading-relaxed pt-1">{me.bio}</p>
            ) : (
              <p className="text-xs text-white/40 italic pt-1">No bio yet — click Edit profile to add one.</p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 mt-6">
          <button type="button" onClick={() => setEditing((v) => !v)} className="btn-primary h-10 px-5">
            {editing ? <X className="w-4 h-4" /> : <Edit3 className="w-4 h-4" />}
            {editing ? 'Cancel' : 'Edit profile'}
          </button>
          <button type="button" onClick={() => void signOut()} className="btn-ghost h-10 px-4 text-xs">
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>

        {editing && (
          <form onSubmit={handleSaveProfile} className="mt-6 pt-6 border-t border-white/10 grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="space-y-1.5 text-xs">
              <span className="text-white/65 font-medium">Display name</span>
              <input
                type="text"
                maxLength={40}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-black/40 border border-white/15 text-sm text-white focus:outline-none focus:border-cyan-300"
              />
            </label>
            <label className="space-y-1.5 text-xs">
              <span className="text-white/65 font-medium">Username (@handle)</span>
              <input
                type="text"
                maxLength={20}
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                className="w-full h-10 px-3.5 rounded-xl bg-black/40 border border-white/15 text-sm text-white focus:outline-none focus:border-cyan-300"
              />
            </label>
            <label className="md:col-span-2 space-y-1.5 text-xs">
              <span className="text-white/65 font-medium">Bio</span>
              <textarea
                rows={3}
                maxLength={300}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="Tell people what you're into…"
                className="w-full p-3.5 rounded-xl bg-black/40 border border-white/15 text-sm text-white focus:outline-none focus:border-cyan-300 resize-none"
              />
            </label>
            <label className="flex items-center gap-2.5 text-xs text-white/80 cursor-pointer">
              <input
                type="checkbox"
                checked={showListening}
                onChange={(e) => setShowListening(e.target.checked)}
                className="accent-cyan-400 w-4 h-4"
              />
              Show what I&apos;m listening to
            </label>
            <label className="flex items-center gap-2.5 text-xs text-white/80 cursor-pointer">
              <input
                type="checkbox"
                checked={allowListenAlong}
                onChange={(e) => setAllowListenAlong(e.target.checked)}
                className="accent-cyan-400 w-4 h-4"
              />
              Allow friends to Listen Along with me
            </label>
            {saveError && <p className="md:col-span-2 text-xs text-amber-200">{saveError}</p>}
            <div className="md:col-span-2 flex justify-end">
              <button type="submit" disabled={saving} className="btn-primary h-10 px-6">
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                Save changes
              </button>
            </div>
          </form>
        )}
        </div>
      </section>

      {/* Find people to follow */}
      <section className="space-y-3">
        <h2 className="section-title">Find people</h2>
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={friendQuery}
            onChange={(e) => setFriendQuery(e.target.value)}
            placeholder="Search by @username or name…"
            className="w-full h-10 pl-10 pr-4 rounded-full bg-white/[0.08] border border-white/10 text-sm text-white placeholder:text-white/45 focus:outline-none focus:border-white/30"
          />
          {searchingFriends && <Loader2 className="w-4 h-4 animate-spin text-cyan-300 absolute right-3.5 top-1/2 -translate-y-1/2" />}
        </div>
        {friendResults.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {friendResults.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => openProfile(u.username)}
                className="surface-card rounded-2xl p-3 flex items-center gap-3 hover:bg-white/[0.08] transition text-left"
              >
                <div className="w-11 h-11 rounded-full overflow-hidden bg-white/10 shrink-0 flex items-center justify-center">
                  {u.avatarUrl ? (
                    <img src={u.avatarUrl} alt={u.displayName} className="w-full h-full object-cover" />
                  ) : (
                    <User className="w-5 h-5 text-white/40" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{u.displayName}</p>
                  <p className="text-xs text-white/50 truncate">@{u.username}</p>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Friends Activity & Listen Along */}
      <section className="space-y-4">
        <h2 className="section-title">Friend activity</h2>
        {friends.length === 0 ? (
          <p className="text-sm text-white/50">Follow people above to see what they&apos;re listening to and listen along live.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {friends.map((f) => {
              const active = listenAlongTarget?.username === f.username;
              return (
                <div key={f.id} className="surface-card rounded-2xl p-4 flex items-center gap-3.5">
                  <button
                    type="button"
                    onClick={() => openProfile(f.username)}
                    className="w-12 h-12 rounded-full overflow-hidden bg-white/10 shrink-0 flex items-center justify-center"
                  >
                    {f.avatarUrl ? (
                      <img src={f.avatarUrl} alt={f.displayName} className="w-full h-full object-cover" />
                    ) : (
                      <User className="w-6 h-6 text-white/40" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => openProfile(f.username)}
                      className="text-sm font-bold text-white hover:underline truncate flex items-center gap-1.5"
                    >
                      <span className="truncate">{f.displayName}</span>
                      <RoleBadge role={f.role ?? null} size="xs" />
                    </button>
                    {f.nowPlaying ? (
                      <p className="text-xs text-cyan-200/90 truncate">
                        {f.nowPlaying.title} · <span className="text-white/60">{f.nowPlaying.artist}</span>
                      </p>
                    ) : (
                      <p className="text-xs text-white/40">Not listening right now</p>
                    )}
                  </div>
                  {f.nowPlaying && f.allowListenAlong && (
                    <button
                      type="button"
                      onClick={() =>
                        active
                          ? stopListenAlong()
                          : startListenAlong({
                              username: f.username,
                              displayName: f.displayName,
                              avatarUrl: f.avatarUrl,
                            })
                      }
                      className={`h-8 px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 shrink-0 transition ${
                        active
                          ? 'bg-rose-500/20 text-rose-200 border border-rose-400/35'
                          : 'bg-white/12 hover:bg-white/20 text-white'
                      }`}
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      {active ? 'Leave' : 'Listen along'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Followed Artists */}
      {followedArtists.length > 0 && (
        <section className="space-y-4">
          <h2 className="section-title">Followed artists</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            {followedArtists.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => openArtist(a.id)}
                className="surface-card rounded-2xl p-4 card-lift text-left space-y-3"
              >
                <CatalogArt src={a.artworkUrl} alt={a.name} round className="w-full aspect-square" />
                <p className="text-sm font-bold text-white truncate">{a.name}</p>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
