import type { ActionType, PacingPreset, PacingSettings, ScanState, Settings } from './types';

const caps = (n: number): Record<ActionType, number> => ({
  remove_follower: n,
  unfollow: n,
  block: Math.round(n / 2),
  follow: Math.round(n / 2),
  unblock: n,
});

export const PACING_PRESETS: Record<Exclude<PacingPreset, 'custom'>, PacingSettings> = {
  safe: {
    preset: 'safe',
    minDelaySec: 60,
    maxDelaySec: 150,
    batchSize: 15,
    batchPauseMin: 30,
    dailyCaps: caps(150),
    activeHours: { start: 8, end: 24 },
    scanDelayMs: [2500, 6000],
    profilePreset: 'safe',
    profileDelaySec: [8, 20],
    profileDailyCap: 1200,
    profileParallel: 1,
    verifyEvery: 20,
  },
  balanced: {
    preset: 'balanced',
    minDelaySec: 40,
    maxDelaySec: 100,
    batchSize: 25,
    batchPauseMin: 20,
    dailyCaps: caps(250),
    activeHours: { start: 7, end: 24 },
    scanDelayMs: [1500, 4000],
    profilePreset: 'balanced',
    profileDelaySec: [5, 12],
    profileDailyCap: 2000,
    profileParallel: 1,
    verifyEvery: 20,
  },
  fast: {
    preset: 'fast',
    minDelaySec: 20,
    maxDelaySec: 50,
    batchSize: 40,
    batchPauseMin: 10,
    dailyCaps: caps(400),
    activeHours: { start: 7, end: 24 },
    scanDelayMs: [1000, 2500],
    profilePreset: 'fast',
    profileDelaySec: [2, 5],
    profileDailyCap: 4000,
    profileParallel: 1,
    verifyEvery: 20,
  },
  // about 10K a day: one every 8 s around the clock, requests and checks included
  max: {
    preset: 'max',
    minDelaySec: 4,
    maxDelaySec: 8,
    batchSize: 500,
    batchPauseMin: 0,
    dailyCaps: caps(10_000),
    activeHours: null,
    scanDelayMs: [1000, 2500],
    profilePreset: 'max',
    profileDelaySec: [0, 1],
    profileDailyCap: 100_000,
    profileParallel: 6,
    verifyEvery: 20,
  },
};

export const DEFAULT_SETTINGS: Settings = {
  pacing: PACING_PRESETS.safe,
  scoring: { preset: 'normal', threshold: 60, engagementPosts: 30 },
  dryRun: true,
  telegram: { enabled: false, token: '', chatId: '' },
  notifyLocal: true,
  theme: 'auto',
  autoRetry: true,
  retryWaitMin: 30,
  acceptedRisk: false,
};

export const emptyScanState = (): ScanState => ({
  phases: {
    followers: { phase: 'followers', status: 'idle', fetched: 0 },
    following: { phase: 'following', status: 'idle', fetched: 0 },
    engagement: { phase: 'engagement', status: 'idle', fetched: 0 },
    profiles: { phase: 'profiles', status: 'idle', fetched: 0 },
  },
  profileQueue: [],
});
