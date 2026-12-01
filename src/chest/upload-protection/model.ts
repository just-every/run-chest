type ReviewState = 'held' | 'released' | 'kept' | 'conflict'
export type HeldChange = { kind?: 'upload'; id: string; item: string | null; space: string; parent: string | null; name: string; source: string | null; checksum: string; size: number; at: string; reasons: string[]; state: ReviewState; outcome?: string; version?: string }
export type RenameEvidence = { item: string; space: string; parent: string | null; before: string; name: string; at: string; source: string | null }
export type RenameChange = RenameEvidence & { kind: 'rename'; id: string; reasons: string[]; state: ReviewState | 'observed'; outcome?: string }
export type Incident = { actor: string; source: string; device: string | null; detectedAt: string; paused: boolean; changes: (HeldChange | RenameChange)[]; resumedAt?: string; resumedBy?: string }
