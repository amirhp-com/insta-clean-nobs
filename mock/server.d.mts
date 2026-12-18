import type { Server } from 'node:http';

export interface MockKnobs {
  rateLimitAfter?: number;
  readRateLimitAfter?: number;
  feedback: boolean;
  silent: boolean;
  checkpoint: boolean;
  loggedOut: boolean;
  latencyMs: number;
  seed: number;
}

export interface MockUser {
  id: string;
  username: string;
  fullName: string;
  kind: 'ghost' | 'active' | 'dormant' | 'casual' | 'celeb' | 'gone' | 'viewer';
  isPrivate: boolean;
  isVerified: boolean;
  defaultPic: boolean;
  isBusiness: boolean;
  posts: number;
  followers: number;
  following: number;
  bio: string;
  externalUrl: string;
  postTimes: number[];
  deactivated: boolean;
}

export interface MockWorld {
  now: number;
  viewer: MockUser;
  users: Map<string, MockUser>;
  byName: Map<string, string>;
  followers: string[];
  following: string[];
  followerSet: Set<string>;
  followingSet: Set<string>;
  blocked: Set<string>;
  requested: Set<string>;
  media: { pk: string; code: string; takenAt: number; likers: string[]; comments: { userId: string; at: number; text: string }[] }[];
  stories: { pk: string; takenAt: number; viewers: string[] }[];
  threads: { id: string; userIds: string[]; lastActivityAt: number }[];
}

export interface MockServer {
  server: Server;
  readonly world: MockWorld;
  readonly knobs: MockKnobs;
  reset(next?: Partial<MockKnobs>): void;
  configure(next: Partial<MockKnobs>): void;
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

export function knobsFromEnv(env?: Record<string, string | undefined>): MockKnobs;
export function createMockServer(options?: Partial<MockKnobs> & { now?: number }): MockServer;
