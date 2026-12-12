import { z } from 'zod';
import { AUTONOMIES, EMPLOYEE_STATUSES, PERMISSION_PROFILES, PROVIDER_IDS } from './enums';

export const ProviderIdSchema = z.enum(PROVIDER_IDS);

export const HireInput = z.object({
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().min(1).max(2000),
  provider: ProviderIdSchema,
  model: z.string().optional(),
  departmentId: z.string().optional(),
  templateId: z.string().optional(),
  // Hire with AI fills these from an approved proposal. Custom permissions are set only in the Studio.
  title: z.string().max(120).optional(),
  instructions: z.string().max(20_000).optional(),
  permissionProfile: z.enum(['readonly', 'standard', 'builder']).optional(),
  autonomy: z.enum(AUTONOMIES).optional(),
  /** A department by name, created if missing; ignored when departmentId is given. */
  departmentName: z.string().trim().min(1).max(80).optional(),
  skillIds: z.array(z.string().max(100)).max(50).optional(),
});
export type HireInput = z.infer<typeof HireInput>;

const posInt = z.number().int().positive();

export const SettingsSchema = z
  .object({
    maxConcurrentAgents: z.number().int().min(1).max(8).default(2),
    maxStepsPerTurn: posInt.default(12),
    turnTimeoutMs: posInt.default(300000),
    maxThreadHops: posInt.default(8),
    maxMessagesPerThread: posInt.default(40),
    maxNewThreadsPerPairPerHour: posInt.default(6),
    /** Most people one CEO message may name (mentions, departments and `to` together). */
    maxFanoutRecipients: z.number().int().min(1).max(100).default(20),
    maxActivationsPerEmployeePerHour: posInt.default(30),
    meetingMaxRounds: posInt.default(3),
    meetingTimeoutMs: posInt.default(900000),
    approvalTimeoutMs: posInt.default(1800000),
    activationMaxAttempts: posInt.default(3),
    defaultProvider: ProviderIdSchema.default('ollama'),
    defaultModel: z.string().min(1).default('qwen2.5:7b'),
    ollamaUrl: z.string().min(1).default('http://127.0.0.1:11434'),
    commandAllowlist: z
      .array(z.string().min(1))
      .default(['node', 'npm', 'npx', 'git', 'python', 'py', 'pytest', 'tsc']),
    /** What run_tests runs; set by the CEO, never by an agent. */
    defaultTestCommand: z.array(z.string().min(1)).min(1).default(['npm', 'test']),
    /** First-run wizard: the step to resume at (1–6) and whether it was finished. */
    wizardStep: z.number().int().min(1).max(6).default(1),
    wizardDone: z.boolean().default(false),
  })
  .strict();
export type Settings = z.infer<typeof SettingsSchema>;

export const DepartmentSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  description: z.string(),
  instructions: z.string(),
  managerId: z.string().nullable(),
  parentId: z.string().nullable(),
  budgetUsd: z.number().nullable(),
  color: z.string().nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Department = z.infer<typeof DepartmentSchema>;

export const NewEmployeeSchema = z.object({
  name: z.string().trim().min(1).max(60),
  title: z.string().default(''),
  role: z.string().trim().min(1).max(2000),
  departmentId: z.string().nullable().default(null),
  managerId: z.string().nullable().default(null),
  provider: ProviderIdSchema,
  model: z.string().nullable().default(null),
  instructions: z.string().default(''),
  avatar: z.record(z.string(), z.unknown()).default({}),
  permissionProfile: z.enum(PERMISSION_PROFILES).default('standard'),
  permissions: z.record(z.string(), z.unknown()).default({}),
  autonomy: z.enum(AUTONOMIES).default('assisted'),
  /** Per-turn cap for Claude turns; above zero when set, null for no cap. */
  budgetUsd: z.number().positive().nullable().default(null),
  maxOpenTasks: z.number().int().positive().default(5),
  status: z.enum(EMPLOYEE_STATUSES).default('active'),
  simulated: z.boolean().default(false),
  /** Tool names this employee never gets, whatever the permissions say. */
  toolsDisabled: z.array(z.string().min(1).max(60)).max(100).default([]),
  /** Off: no `remember` tool and no private memory in prompts or searches. */
  memoryEnabled: z.boolean().default(true),
  /** Absolute folder for the employee's workspace (inside `<dataDir>/workspaces`); null = the default one. */
  workingDir: z.string().max(500).nullable().default(null),
});
export type NewEmployee = z.input<typeof NewEmployeeSchema>;

export const EmployeeSchema = NewEmployeeSchema.extend({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Employee = z.infer<typeof EmployeeSchema>;

export const CompanySchema = z.object({
  name: z.string().min(1),
  instructions: z.string(),
  budgetUsd: z.number().nullable(),
  createdAt: z.string(),
});
export type Company = z.infer<typeof CompanySchema>;

/** What a meeting's chair writes at the end (structured output, validated on the server). */
export const MeetingSummarySchema = z.object({
  summary: z.string(),
  decisions: z.array(z.string()),
  disagreements: z.array(z.string()),
  actionItems: z.array(z.object({ title: z.string().min(1), ownerName: z.string() })),
});
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;

/** What Hire with AI asks the model for (structured output, validated on the server). */
export const HireProposalSchema = z.object({
  name: z.string().trim().min(1).transform((s) => s.slice(0, 60)),
  title: z.string().trim().transform((s) => s.slice(0, 120)),
  role: z.string().trim().min(1).transform((s) => s.slice(0, 2000)),
  department: z.string().trim().transform((s) => s.slice(0, 80)),
  instructions: z.string().transform((s) => s.slice(0, 20_000)),
  permissionProfile: z.enum(PERMISSION_PROFILES),
  autonomy: z.enum(AUTONOMIES),
  skills: z.array(z.string()).max(20),
});
export type HireProposalDraft = z.infer<typeof HireProposalSchema>;
