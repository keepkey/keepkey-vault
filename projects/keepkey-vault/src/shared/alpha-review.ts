export type ReviewCounts = Record<string, number>
export type VaultReviewProfile = 'dev' | 'stable' | 'canary'
export type ReviewScope = 'fixtures' | 'current' | 'all'
export interface ProfileReview {
  channel: VaultReviewProfile
  evidence: ReviewCounts
  historicalSources: ReviewCounts
  recordedChecks: ReviewCounts
  swapProviders: ReviewCounts
  cachedDescriptions: ReviewCounts
  requests: number
  outcomes: ReviewCounts
  fixtureProbes: ReviewCounts
  groups: { family: string; profile: string; description: string; outcome: string; count: number }[]
}
export type PublicReview = {
  id: string; trust: string; outcome: string
  screens: { title: string; body: string; sha256: string; pixels: string }[]
}
export interface AlphaReport {
  version: 1
  revision: string
  digest: string
  created: number
  profiles: ProfileReview[]
  fixtures: PublicReview[]
}
export type AlphaReviewCommand = { action: 'status' | 'cancel' } | { action: 'start'; scope: ReviewScope }
export type AlphaReviewStatus =
  | { state: 'unavailable' | 'idle' | 'cancelled' | 'failed' }
  | { state: 'running'; phase: string; done: number; total: number }
  | { state: 'complete'; report: AlphaReport }
