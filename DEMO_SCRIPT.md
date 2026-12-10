# Demo video outline (about 5 minutes)

Record with real API keys set, so answers come from Claude, not the stand-in. Prepare two documents: a PDF with a table (pricing, fee schedule or similar), and an older and a newer version of one policy where one number changed.

## Part 1: the product (about 3½ minutes)

1. **Sign up** (15s). Create an account. Mention: passwords are hashed; sessions are server-side, so logging out revokes access immediately.
2. **Upload a PDF with tables** (30s). Point out pages, version 1, and the warning if any pages had no readable text.
3. **Ask a question answered by a table** (45s). For example "How much is the Pro plan per year?". Click the source marker: document, page, version, the exact quote, then "Show full passage" to show the table row.
4. **Ask something the documents don't cover** (20s). For example "What's the pet policy?". Show "Not in your documents" instead of a guess.
5. **Upload a newer version** (45s). Ask a question about the number that changed with the old version, then click "New version" and upload the new one. Ask again: the answer shows the new number and "v2" on the source. Mention: the old version's text was deleted, not hidden.
6. **Try uploading the new file as a separate document** (15s). Show the message pointing to "New version".
7. **Delete** (20s). Delete a document: it disappears and the conversation clears. Mention: every chunk is deleted with it, no file or chat history was ever stored, and "Delete account" removes everything.
8. **Privacy** (20s, optional). Log in as a second user and ask about the first user's document: nothing found.

## Part 2: the decision I'd defend hardest (about 1½ minutes)

**Every quote is checked against the document before the answer is shown.**

- Users said a wrong answer is worse than no answer, and they need to see where answers come from.
- Language models can cite the wrong page or invent a quote that sounds right.
- So the model must give a word-for-word quote for every source it uses, and the server checks each quote against the stored text of that exact passage. Citations that don't match are removed. If none match, the answer is withheld and the user sees the closest passages instead.
- Trade-off: some correct answers get withheld when the model paraphrases. For people making real decisions, "I can't verify this" is better than a confident wrong answer.
- Limit: it proves the quote is real, not that the reasoning is right. That's why the quote is always shown, so the user can check it in one glance.
- Show it: `backend/src/qa.ts` (`verifyDraft`) and the tests in `backend/test/chat.test.ts` where a fabricated "90 days" quote gets the answer withheld.
