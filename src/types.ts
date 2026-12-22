// Shared data model. Every module talks in these types.

export type UserId = string;

/** A user as it comes back in a followers / following / likers list. */
export interface ListUser {
  id: UserId;
  username: string;
  fullName: string;
  isPrivate: boolean;
  isVerified: boolean;
  picUrl: string;
  /** true when the account still uses Instagram's default avatar */
  defaultPic: boolean;
}

export interface Page<T> {
  items: T[];
  /** cursor for the next page, undefined when this was the last one */
  next?: string;
}

/** Data from the deep profile check (one request per account). */
export interface ProfileInfo {
  posts: number;
  followers: number;
  following: number;
  bio: string;
  externalUrl: string;
  /** ms epoch of the newest post we could see; undefined if none or hidden */
  lastPostAt?: number;
  /** false when the account is private and we don't follow it, so posts are hidden */
  postsVisible: boolean;
  hasActiveStory?: boolean;
  isBusiness?: boolean;
}

export interface Engagement {
  /** likes on my recent posts */
  likes: number;
  /** comments on my recent posts */
  comments: number;
  /** viewed one of my live stories (last 48h only) */
  storyViews: number;
  /** we have a DM thread together */
  dmThread: boolean;
  /** ms epoch of the newest interaction we know about */
  lastInteractionAt?: number;
}

export interface Account extends ListUser {
  followsMe: boolean;
  iFollow: boolean;
  /** position in my followers list, 0 = newest follower */
  followerIndex?: number;
  followingIndex?: number;
  /** ms epoch, only from the Meta "Download your information" import */
  followedMeAt?: number;
  iFollowedAt?: number;
  profile?: ProfileInfo;
  profileCheckedAt?: number;
  /** 'not_found' when the account is gone or deactivated */
  profileError?: string;
  engagement: Engagement;
  /** on the user's keep-list, never suggested */
  kept: boolean;
  /** user has hidden the protection and allows actions on this account */
  overrideProtection?: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  /** set when the account was missing from the latest scan of a list it used to be in */
  goneAt?: number;
}

export type ProtectReason = 'mutual' | 'verified' | 'engaged' | 'dm' | 'kept';

export interface Reason {
  code: string;
  /** short chip text, e.g. "0 posts" */
  label: string;
  /** contribution to the score, can be negative */
  weight: number;
}

export interface ScoreResult {
  /** 0..100, higher = more likely a ghost */
  score: number;
  reasons: Reason[];
  protections: ProtectReason[];
  /** score >= threshold and no protection (or protection overridden) */
  suggested: boolean;
}

export type ScorePreset = 'strict' | 'normal' | 'gentle';

export interface ScoreConfig {
  preset: ScorePreset;
  /** 0..100 */
  threshold: number;
  /** how many of my recent posts count for "never engaged" */
  engagementPosts: number;
}

export type ActionType = 'remove_follower' | 'unfollow' | 'block' | 'follow' | 'unblock';

export type ItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'cancelled';

export interface QueueItem {
  /** `${runId}:${userId}` */
  id: string;
  runId: string;
  userId: UserId;
  username: string;
  picUrl?: string;
  type: ActionType;
  status: ItemStatus;
  attempts: number;
  error?: string;
  /** ms epoch when it finished */
  doneAt?: number;
  /** order inside the run */
  seq: number;
  /** set on undo items: the QueueItem id being undone */
  undoOf?: string;
  /** set by the silent-block check: true = verified on Instagram, false = did not stick */
  verified?: boolean;
  /** set on an item once an undo item for it has been created */
  undoneBy?: string;
}

export type RunStatus = 'queued' | 'running' | 'paused' | 'stopped' | 'done';

export interface Run {
  id: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  type: ActionType;
  /** true when this run undoes another run's items */
  isUndo: boolean;
  status: RunStatus;
  pauseReason?: string;
  /** ms epoch until which the run waits (cooldown, daily cap, active hours) */
  resumeAt?: number;
  dryRun: boolean;
  total: number;
  done: number;
  failed: number;
  skipped: number;
}

export type PacingPreset = 'safe' | 'balanced' | 'fast' | 'max' | 'custom';

export interface PacingSettings {
  preset: PacingPreset;
  /** random gap between two actions, seconds */
  minDelaySec: number;
  maxDelaySec: number;
  /** after this many actions take a long break */
  batchSize: number;
  batchPauseMin: number;
  dailyCaps: Record<ActionType, number>;
  /** local hours [start, end) when actions may run; null = any time */
  activeHours: { start: number; end: number } | null;
  /** random gap between two list-page requests while scanning, ms */
  scanDelayMs: [number, number];
  /** speed chosen for the deep check, separate from the action preset */
  profilePreset: PacingPreset;
  /** random gap between two deep profile checks, seconds */
  profileDelaySec: [number, number];
  /** requests of the deep check per day, one or two per profile */
  profileDailyCap: number;
  /** profiles read at the same time */
  profileParallel: number;
  /** re-check friendship of a few done items every N actions (silent-block check) */
  verifyEvery: number;
}

export interface TelegramSettings {
  enabled: boolean;
  token: string;
  chatId: string;
  /** message id of the live progress message, edited in place */
  liveMessageId?: number;
}

export interface Settings {
  pacing: PacingSettings;
  scoring: ScoreConfig;
  dryRun: boolean;
  telegram: TelegramSettings;
  notifyLocal: boolean;
  theme: 'auto' | 'dark' | 'light';
  /** after Instagram refuses actions, wait and try again on its own instead of waiting for Resume */
  autoRetry: boolean;
  /** first wait in minutes; it doubles while Instagram keeps refusing, up to a day */
  retryWaitMin: number;
  /** user has accepted the risk notice */
  acceptedRisk: boolean;
}

export type ScanPhase = 'followers' | 'following' | 'engagement' | 'profiles';

export interface ScanPhaseState {
  phase: ScanPhase;
  status: 'idle' | 'running' | 'paused' | 'done' | 'error';
  fetched: number;
  /** expected total if known (e.g. follower count from my profile) */
  total?: number;
  cursor?: string;
  error?: string;
  /** what Instagram answered, shown under the error */
  errorDetail?: string;
  /** parts Instagram did not let us read; the phase went on without them */
  missed?: string[];
  startedAt?: number;
  finishedAt?: number;
}

/** suspects: likely ghosts not checked yet; unchecked: everyone not checked yet; all: everyone, read again */
export type DeepScope = 'suspects' | 'unchecked' | 'all';

/** one finished scan, kept so its numbers and the accounts it checked can be looked at later */
export interface ScanRecord {
  startedAt: number;
  finishedAt: number;
  phases: ScanPhase[];
  followers?: number;
  following?: number;
  /** posts whose likes or comments were read */
  postsRead?: number;
  /** profiles the deep check read in this scan */
  profilesChecked?: number;
  profileScope?: DeepScope;
  missed?: string[];
}

export interface ScanState {
  /** phases of the current scan, so it can be resumed after a reload */
  wanted?: ScanPhase[];
  viewer?: { id: UserId; username: string; followers?: number; following?: number };
  phases: Record<ScanPhase, ScanPhaseState>;
  /** ms epoch until which the scan waits after a rate limit */
  resumeAt?: number;
  /** ids queued for the deep profile check */
  profileQueue: UserId[];
  /** who the current deep check covers */
  profileScope?: DeepScope;
  lastFullScanAt?: number;
  /** the finished phases a new scan replaced, so it can be called off */
  previous?: Partial<Record<ScanPhase, ScanPhaseState>>;
}

export interface FriendshipStatus {
  following: boolean;
  followedBy: boolean;
  blocking: boolean;
  outgoingRequest: boolean;
}

export type IgErrorKind =
  | 'rate_limit'
  | 'feedback_required'
  | 'checkpoint'
  | 'login_required'
  | 'not_found'
  /** Instagram no longer serves this address; says nothing about the account asked for */
  | 'unavailable'
  | 'network'
  | 'unknown';

export class IgError extends Error {
  kind: IgErrorKind;
  status?: number;
  /** endpoint that answered, ids removed */
  path?: string;
  constructor(kind: IgErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'IgError';
    this.kind = kind;
    this.status = status;
  }
  /** errors that must stop all work and wait (cooldown or user action) */
  get isBlocking(): boolean {
    return this.kind !== 'not_found' && this.kind !== 'unavailable' && this.kind !== 'unknown';
  }
}

/** Everything that touches Instagram goes through this. One implementation talks to instagram.com, tests use the mock. */
export interface IgApi {
  /** username and counts are missing when only the id could be read */
  viewer(): Promise<{ id: UserId; username: string; followers?: number; following?: number }>;
  followers(userId: UserId, cursor?: string): Promise<Page<ListUser>>;
  following(userId: UserId, cursor?: string): Promise<Page<ListUser>>;
  /** lastPostAt is left out, it takes a request of its own: lastPost() */
  profile(userId: UserId): Promise<ProfileInfo & ListUser>;
  lastPost(username: string): Promise<number | undefined>;
  myMedia(userId: UserId, cursor?: string): Promise<Page<{ id: string; code: string; takenAt: number }>>;
  likers(mediaId: string): Promise<ListUser[]>;
  comments(mediaId: string, cursor?: string): Promise<Page<{ user: ListUser; at: number }>>;
  storyViewers(userId: UserId): Promise<ListUser[]>;
  dmThreads(cursor?: string): Promise<Page<{ userIds: UserId[]; lastActivityAt: number }>>;
  friendship(userId: UserId): Promise<FriendshipStatus>;
  act(type: ActionType, userId: UserId): Promise<void>;
}

export interface JournalExport {
  app: 'insta-clean-nobs';
  version: number;
  exportedAt: number;
  viewer?: string;
  runs: Run[];
  items: QueueItem[];
}
