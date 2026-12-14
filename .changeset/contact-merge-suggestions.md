---
"@inboxapp/sdk": minor
---

Add contact merge suggestions, direct merges and profile management to both clients.

- Review possible duplicates with `contacts.listSuggestions` or expand `suggestions` on a contact. Use `contacts.decideSuggestion` to merge or dismiss a reviewed group.
- Merge contacts directly with `contacts.merge`, attach a profile with `contacts.linkProfile` or move it to a new contact with `contacts.unlinkProfile`. Pass `idempotencyKey` to safely retry decisions, merges and unlinks.
- Search contacts with `q`, read `socials`, and add or remove phones and social handles with `contacts.update`.
- Handle `contact.created`, `contact.deleted`, `contact.updated` and field-specific `contact.updated.*` events in webhooks and `events.list`.
- Catch `cannotMerge` as `CannotMerge` for both HTTP 409 and 422. Check `status` and `details.reason` to distinguish them.
