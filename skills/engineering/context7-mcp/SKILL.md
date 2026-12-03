---
name: context7-mcp
description: Fetch current library documentation through Context7. Use when the user asks about libraries, frameworks, or API references, asks setup or configuration questions, wants code examples or code generation involving a library, or mentions specific frameworks like React, Vue, Next.js, Prisma, Supabase, etc.
---

Answer library and framework questions from current Context7 documentation rather than training data.

1. **Resolve the library ID.** Call `resolve-library-id` with `libraryName` (the library from the user's question) and `query` (what to look up; it improves relevance ranking).
2. **Pick the match.** Prefer the exact or closest name match, the official/primary package over community forks, and a version-specific ID when the user named a version ("React 19", "Next.js 15"). Higher benchmark scores mean better documentation quality.
3. **Query the docs.** Call `query-docs` with `libraryId` (e.g. `/vercel/next.js`) and a `query` scoped to a single concept. A question spanning several concepts (e.g. routing, auth and caching) gets one `query-docs` call per concept on the same library ID, because combined queries dilute ranking and return shallow results; query them together only when the question is about how they interact.
4. **Answer.** Done when the response uses the fetched docs, includes their relevant code examples, and cites the library version where it matters.
