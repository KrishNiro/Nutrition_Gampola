import { sql } from 'drizzle-orm';
import {
  pgTable, serial, integer, text, boolean, timestamp, jsonb, index, uniqueIndex, check,
} from 'drizzle-orm/pg-core';

const time = (name) => timestamp(name, { withTimezone: true, mode: 'date' });

export const schools = pgTable('schools', {
  id: serial('id').primaryKey(),
  census: text('census').notNull().unique(),
  name: text('name').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').notNull(),
  schoolId: integer('school_id').references(() => schools.id, { onDelete: 'restrict' }),
  passwordHash: text('password_hash').notNull(),
  active: boolean('active').notNull().default(true),
  mustChangePassword: boolean('must_change_password').notNull().default(false),
  createdAt: time('created_at').notNull().defaultNow(),
}, (table) => [
  check('users_role_check', sql`${table.role} in ('admin', 'officer', 'teacher', 'nutrition', 'finance')`),
  check('users_teacher_school_check', sql`${table.role} <> 'teacher' or ${table.schoolId} is not null`),
  index('users_school_idx').on(table.schoolId),
]);

export const reports = pgTable('reports', {
  id: serial('id').primaryKey(),
  kind: text('kind').notNull(),
  schoolId: integer('school_id').notNull().references(() => schools.id, { onDelete: 'restrict' }),
  authorId: integer('author_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  period: text('period').notNull(),
  recordKey: text('record_key').notNull().unique(),
  status: text('status').notNull().default('draft'),
  version: integer('version').notNull().default(1),
  data: jsonb('data').notNull().default({}),
  submittedData: jsonb('submitted_data'),
  submittedAt: time('submitted_at'),
  editReason: text('edit_reason'),
  createdAt: time('created_at').notNull().defaultNow(),
  updatedAt: time('updated_at').notNull().defaultNow(),
}, (table) => [
  check('reports_kind_check', sql`${table.kind} in ('monitoring', 'students', 'nutrition', 'expenditure', 'suppliers')`),
  check('reports_status_check', sql`${table.status} in ('draft', 'submitted', 'edit_requested', 'reopened')`),
  check('reports_version_check', sql`${table.version} > 0`),
  check('reports_data_object_check', sql`jsonb_typeof(${table.data}) = 'object'`),
  index('reports_kind_period_school_idx').on(table.kind, table.period, table.schoolId),
  index('reports_author_idx').on(table.authorId),
  index('reports_status_idx').on(table.status),
]);

export const reportRevisions = pgTable('report_revisions', {
  id: serial('id').primaryKey(),
  reportId: integer('report_id').notNull().references(() => reports.id, { onDelete: 'restrict' }),
  version: integer('version').notNull(),
  data: jsonb('data').notNull(),
  status: text('status').notNull(),
  actorId: integer('actor_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  createdAt: time('created_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('report_revisions_report_version_idx').on(table.reportId, table.version),
  check('report_revisions_version_check', sql`${table.version} > 0`),
]);

export const auditLog = pgTable('audit_log', {
  id: serial('id').primaryKey(),
  actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: integer('entity_id'),
  detail: jsonb('detail').notNull().default({}),
  createdAt: time('created_at').notNull().defaultNow(),
}, (table) => [index('audit_log_entity_idx').on(table.entityType, table.entityId)]);

export const passwordResets = pgTable('password_resets', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: time('expires_at').notNull(),
  usedAt: time('used_at'),
  createdAt: time('created_at').notNull().defaultNow(),
}, (table) => [index('password_resets_user_idx').on(table.userId)]);
