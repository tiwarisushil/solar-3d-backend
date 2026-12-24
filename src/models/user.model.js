import mongoose from 'mongoose';
import { ROLES, STAFF_PERMISSIONS } from '../constants/index.js';
import { PERMISSIONS_VERSION } from '../constants/permissions.js';
import { schemaOptions, text } from './schemaOptions.js';

const userSchema = new mongoose.Schema(
  {
    // sign-in email. Staff may have a phone number instead (they then sign in with that), so it can be absent — never ''
    email: { type: String, lowercase: true, trim: true, maxlength: 200, set: (v) => (typeof v === 'string' && v.trim() ? v : undefined) },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: Object.values(ROLES), required: true },
    name: text(120),
    company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
    organization: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', default: null, index: true },
    client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', default: null, index: true }, // for role 'client': the client record this login belongs to
    /** Direct manager (area manager) — same branch, role agent only. */
    manager: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    // agents (field staff) — managed by their company. A staff member can sign in with this number, so it is
    // unique among staff (checked in agent.service.js)
    phone: text(40, { index: true }),
    jobTitle: text(80), // legacy single role; prefer `roles`
    roles: { type: [{ type: String, trim: true, maxlength: 40 }], default: () => [] },
    // what this staff member may do in the company workspace beyond their own assigned steps (role 'agent' only):
    // the permissions of their roles plus these extra grants on their own account (see constants/permissions.js)
    staffRoles: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Role' }], default: () => [] },
    permissions: { type: [{ type: String, enum: STAFF_PERMISSIONS }], default: () => [] },
    permissionsVersion: { type: Number, default: PERMISSIONS_VERSION }, // names of `permissions`; older accounts are migrated once
    photo: text(300), // /uploads/… portrait (optional)
    active: { type: Boolean, default: true }, // an inactive agent cannot sign in
    lastLoginAt: Date,
    tokenVersion: { type: Number, default: 0 }, // bumped when the password changes: every older sign-in token stops working
    // internal: bumped inside the company admin's sign-in transaction so simultaneous sign-ins conflict (session.service.js); not tokenVersion
    sessionVersion: { type: Number, default: 0, select: false },
  },
  schemaOptions,
);

// unique among the accounts that have one (see migrations/userEmailIndex.migration.js for the older, stricter index)
userSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });

export const User = mongoose.model('User', userSchema);
