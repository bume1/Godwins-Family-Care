// ============================================================================
// deactivated.js — WHO SEES A DEACTIVATED ACCOUNT (owner, 2026-12-03).
//
// "When an account is deactivated for a patient or client, it should hide
// them from the view of all staff except admin. For admin only, the clients
// or staff that are deactivated or leave are in a collapsible list at the
// bottom of the patient list, client list or user/staff list."
//
// THE RULE, in one place:
//   * A person (staff, patient, family contact) is deactivated when their
//     account is set to inactive (accountStatus 'inactive').
//   * The Super Admin and Managers see deactivated people, but only in a separate
//     "Deactivated" list at the bottom of the Patients, Clients and Users
//     lists. Every list a page uses for work (pickers, directories, search,
//     care team choices) leaves them out for them too.
//   * Everyone else on staff never sees them: lists, pickers and search all
//     leave them out.
//
// What this does NOT hide: work already done for that person (signed notes,
// billing, payroll, audit history). Those records stay where they are, so a
// visit can still be billed and a former employee can still be paid.
//
// Pure: no I/O. server.js, the routes and the tests call these.
// ============================================================================

const accountTypes = require('./accountTypes');

const isDeactivated = (u) => !!u && u.accountStatus === 'inactive';
const isActive = (u) => !!u && !isDeactivated(u);

// Only an active Super Admin or Manager sees the Deactivated lists (owner,
// 2026-12-03). A care coordinator is stored with isManager too, so the
// account type decides, never the flag.
function canSeeDeactivated(viewer) {
  if (!viewer || isDeactivated(viewer)) return false;
  if (viewer.role === 'admin') return true;
  return accountTypes.accountTypeOf(viewer) === accountTypes.TYPES.MANAGER;
}

// Drop deactivated people from a list.
function activeOnly(list) {
  return (Array.isArray(list) ? list : []).filter(isActive);
}

// Split a list into the people everyone works with and, for the Super Admin
// only, the deactivated ones. A viewer who may not see them gets [].
function split(viewer, list) {
  const all = Array.isArray(list) ? list.filter(Boolean) : [];
  return {
    active: all.filter(isActive),
    deactivated: canSeeDeactivated(viewer) ? all.filter(isDeactivated) : []
  };
}

// For a list the viewer reads whole (the user list): the Super Admin gets
// everyone (the page splits them), everyone else gets active people only.
function visibleTo(viewer, list) {
  const all = Array.isArray(list) ? list.filter(Boolean) : [];
  return canSeeDeactivated(viewer) ? all : all.filter(isActive);
}

module.exports = { isDeactivated, isActive, canSeeDeactivated, activeOnly, split, visibleTo };
