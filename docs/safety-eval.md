# Testing the safety classifier

The script sends 82 invented English, Hindi and Hinglish messages (`scripts/safety-eval/cases.ts`) through the word rules, the model, and both together. It reports false negatives and false positives separately, with the model, prompt and dataset used.

## Test key

Use a key that is only for this test.

- Best: a separate Groq account or organization on the free tier, with no card. It cannot be charged.
- Groq spend limits cover a whole organization. Do not set one for testing in the organization the live app uses: reaching it blocks the live AI as well.
- Inside the test organization, put the key in its own project and allow only `openai/gpt-oss-120b`.
- Revoke the key after the run.
- Never paste it into a chat, a file in this repository or a screenshot.

## Run

```
npm install
read -rs SAFETY_EVAL_GROQ_API_KEY && export SAFETY_EVAL_GROQ_API_KEY
npm run eval:safety
unset SAFETY_EVAL_GROQ_API_KEY
```

It takes about 9 minutes. Results are saved in `eval-results/`, which git ignores. They hold the invented messages and the answers, never the key. The script stops if `GROQ_API_KEY` is set.

Word rules only, no key: `npm run eval:safety -- --rules-only`.
