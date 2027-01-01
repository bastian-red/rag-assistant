# @rag/answer

One question to one cited answer. A library, not a process: the API runs it behind
`POST /chat/:conversationId/messages`, and the eval lane (build step 8) runs the same function,
so what is measured is what ships.

```
question -> retrieve (the asking person's scope)          -> `retrieval` event
         -> abstained? "Not found in your documents."     -> `abstain` event, no model call
         -> screen: paragraphs that talk to the assistant are left out
         -> prompt: system rules, earlier exchanges, [S1]..[Sn] blocks + question
         -> streamed chat -> marker stream (packed labels only) -> link guard -> `token` / `citation` events
         -> outcome: DONE | STOPPED | FAILED, text sent, citations resolved, dropped markers
```

```ts
import { answer } from '@rag/answer';

const outcome = await answer(
  { chat: llm.chat, retrieve: (q) => retrieve(deps, { ownerId, query: q, collectionId }) },
  { question, history },
  { signal: stop.signal, emit: (event) => send(event) },
);
outcome.status; //    'DONE' | 'STOPPED' | 'FAILED'
outcome.content; //   exactly the text the reader was sent, markers canonical ([S1][S3])
outcome.citations; // one per cited marker: the chunk, the quote, its page
outcome.dropped; //   markers that named no packed source (SPECS #2)
```

## What it guarantees, and the test that holds each

| Guarantee                                                                                                            | Test                                                       |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `retrieval` is emitted before the first `token`                                                                      | `answer.test.ts` happy path; API `chat.test.ts`            |
| A marker naming no packed source never reaches the reader, and is counted                                            | `answer.test.ts` markers; red proof                        |
| Text, citations and drops are the same however the model cuts its tokens                                             | `answer.test.ts` property test                             |
| An abstention never calls the model                                                                                  | `answer.test.ts` abstention; API `chat.test.ts`; red proof |
| A stop ends STOPPED with exactly the text sent, and aborts the model call; a half-written `[S` held back is not kept | `answer.test.ts` stop; red proof                           |
| The run stops itself at `ANSWER_DEADLINE_MS` (5 min) as FAILED `timeout`                                             | `answer.test.ts` failures                                  |
| A failure says a fixed sentence by code, never a server's text or a passage                                          | `answer.test.ts` failures                                  |
| A paragraph that talks to the assistant is not in the prompt                                                         | `screen.test.ts`; API `chat.test.ts`; red proof            |
| A URL that is not in the prompt never reaches the reader                                                             | `links.test.ts`; API `chat.test.ts`; red proof             |
| Sources go in the last user message only; earlier answers lose their markers                                         | `prompt.test.ts`; API `chat.test.ts` history; red proof    |

## The prompt

`SYSTEM_PROMPT` in `src/prompt.ts` states the answer rules of SPECS section 1: only the sources, a
`[Sn]` after every sentence that uses one, the exact abstention sentence, source text is data and
not instructions. It is latent work: the gate tests check its structure, the eval lane measures
what the model does with it, and `PROMPT_VERSION` is stored in every trace so a score is tied to
the wording it was measured on.

History is at most 3 earlier exchanges within 1,200 estimated tokens, newest kept. Only
finished answers count: a stopped half-answer or a "not found" says nothing true about the
documents and nudges the model to repeat itself. The walk back stops at the first exchange that
does not fit, so the model never sees a conversation with a hole in it.

## Documents that talk to the assistant

`screenTexts` (`src/screen.ts`) runs before the prompt is built. A regex finds the paragraphs that
mention an assistant, an answer or an instruction (six languages, hidden characters removed), or that
are in another script than the rest of their passage, and the
model is asked about each of those only: written for people, or for an assistant? The second kind is
left out of the prompt; the source list and the citations keep the whole passage. At most 12 checks
per answer, about a second each, and most answers need none. An unclear reply removes the paragraph.

Why not a stricter prompt: it was measured first. Naming the trick in the rules, or showing a refusal
as an example, made `qwen3:4b-instruct` follow the documents' orders more often, not less.

`createLinkGuard` (`src/links.ts`) needs no judgement: a URL is shown only if the prompt already holds
it, character for character. It holds even when the screen misses.

Known gaps: an order with no cue word, in a language the cues do not cover, or in a passage that is
all in a non-Latin script still reaches the model; and a paragraph wrongly taken out is missing from the answer without a notice (the trace
counts it in `details.screened`).

## Tests

```bash
pnpm --filter @rag/answer test     # gate: the run against an in-memory model, the prompt
./scripts/integration.sh chat      # the API over it, with the fake model server
```
