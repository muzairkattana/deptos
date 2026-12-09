# DeptOS Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **Default Deny**: All unmatched paths are unconditionally denied (`match /{document=**} { allow read, write: if false; }`).
2. **Verified Identity**: Every write requires `request.auth != null && request.auth.token.email_verified == true`.
3. **Strict Owner Isolation**: Every user-scoped resource under `/users/{userId}/...` enforces `userId == request.auth.uid` and `incoming().ownerId == request.auth.uid` (or `incoming().uid == request.auth.uid`).
4. **PII Isolation**: User email is isolated in `/users/{userId}/private/{docId}` and readable ONLY by the owner or a verified admin (`isAdmin()`).
5. **Master Gate Relational Integrity**: Every `/users/{userId}/chatThreads/{threadId}/messages/{messageId}` write verifies via `get()` that the parent `/users/{userId}/chatThreads/{threadId}` exists and is owned by `request.auth.uid`. Every `/users/{userId}/records/{recordId}` create verifies via `exists()` that the referenced `/users/{userId}/forms/{formId}` exists.
6. **Temporal Integrity**: `createdAt == request.time` on create; `updatedAt == request.time` on update; `createdAt` and `ownerId`/`uid` are strictly immutable on update.
7. **Anti-Update-Gap & Strict Keys**: Every write validates through a standalone `isValid*()` helper checking required keys (`hasAll`), allowed keys (`hasOnly`), field types, enum membership, regex ID format (`^[a-zA-Z0-9_\-]+$`), and string `.size()` bounds.
8. **Secure List Queries**: Every `allow list` validates `resource.data.ownerId == request.auth.uid` with zero `get()`/`exists()` calls inside `list`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Write**: Anonymous write to `/users/u1/forms/f1` -> `PERMISSION_DENIED`.
2. **Unverified Email Admin Spoof**: Token with `email: "23mdbcs468@uetmardan.edu.pk"` and `email_verified: false` attempting admin read on `/users/other/private/info` -> `PERMISSION_DENIED`.
3. **Cross-Tenant PII Read**: Authenticated user `u2` attempting `get` on `/users/u1/private/info` -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Create**: User `u1` creating `/users/u1/forms/f1` with `ownerId: "u2"` -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: User `u1` creating `/users/u1/forms/f1` with extra field `isAdmin: true` -> `PERMISSION_DENIED`.
6. **Path ID Poisoning**: Document ID containing illegal characters (`../evil$id`) or length > 128 -> `PERMISSION_DENIED`.
7. **Value / Size Poisoning (Denial of Wallet)**: Updating `title` on a form with a 5,000-character string (exceeding `maxLength: 200`) -> `PERMISSION_DENIED`.
8. **Immutable Owner Hijack on Update**: Updating a chat thread attempting to change `ownerId` or `createdAt` -> `PERMISSION_DENIED`.
9. **Client-Forged Timestamp**: Creating a form with client-provided `createdAt` != `request.time` -> `PERMISSION_DENIED`.
10. **Orphaned Subcollection Message**: Creating `/users/u1/chatThreads/missing-thread/messages/m1` where parent thread does not exist -> `PERMISSION_DENIED`.
11. **Invalid Enum Model Injection**: Creating a chat thread with `model: "gemini-1.5-pro"` (not in allowlisted Gemini 3.1/4 enum) -> `PERMISSION_DENIED`.
12. **Blanket Query Scraping**: User `u2` listing `/users/u1/records` where `resource.data.ownerId != request.auth.uid` -> `PERMISSION_DENIED`.
