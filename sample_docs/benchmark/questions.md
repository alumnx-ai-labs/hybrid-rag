# Test questions and correct answers

Upload the 4 PDFs, then ask each question in both panels. Compare the answer with the 'Correct answer' column.

## A. Exact-match questions (hybrid should help)

| # | Question | Correct answer |
|---|---|---|
| 1 | Which department is EMP-10855 in, and where is the office? | Marta Okoye: Legal, Lisbon |
| 2 | What is the extension of Sarah Hartman? | 5198 (ID EMP-10288) |
| 3 | What is the unit price of part BLT-4061-D? | 2.57 USD (Bolt size L, Orsini Works) |
| 4 | Who supplies part BLT-4166-D and what is its lead time? | Brightline Parts, 3 days |
| 5 | What was the root cause of incident INC-2026-0101? | bad deploy rolled back (service billing-api, SEV1) |
| 6 | How was incident INC-2026-0140 resolved? | retry policy tuned (error ERR-6771) |

## B. Meaning-based questions (vector should do fine, hybrid should match)

| # | Question | Correct answer |
|---|---|---|
| 7 | Can I work from abroad for a month? | Needs people-team approval beyond 20 days per year |
| 8 | How much time off do new parents get? | 16 weeks at full pay for each parent |
| 9 | What should I do if my laptop is stolen? | Report it within one hour |
| 10 | Is there money for me to attend a conference? | Yes, 1200 dollars yearly learning budget |

## C. Aggregation questions (both are likely to struggle)

| # | Question | Note |
|---|---|---|
| 11 | How many SEV1 incidents were there in total? | Needs counting over the whole log, not 5 chunks |
| 12 | Which supplier has the most parts? | Needs counting over the whole catalog |
