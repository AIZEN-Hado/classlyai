# Training log

Why this folder exists: the two small networks here were trained on rented GPUs and cost real money. Keep them, and keep this record.

## What is here

| Part | Where |
| --- | --- |
| Fine-tuned short-answer grader and tutor reranker (int8 ONNX, about 23 MB each) | `artifacts/grader`, `artifacts/reranker`, each with `meta.json` (base model, threshold, training data hashes, cross-validation scores) |
| Training code | `train.py` (grader and reranker), `sentence_data.py` (sentence-level pairs for the reranker) |
| Data | `corpus.json` (lessons split by lesson before paraphrasing), `sentence-labels.json`, `blind.jsonl` with its hash `blind.sha256` (locked before tuning), `checker-eval.jsonl`, `quote-eval.json` |
| Baseline for comparison | `baselines/mlp` (the earlier MLP grader) |
| Loader | `runtime.js` (ONNX through `@huggingface/transformers`), checked by `check.js` |
| Results and method | `README.md` |

All labels are synthetic and written by one author. Scores from these models are advisory until instructors review real answers.

## Re-checking the shipped models

```sh
npm install --prefix ml
npm run check --prefix ml
```

This verifies the blind set is unchanged, then reproduces the recorded grader result (35 of 40 exact scores, 2 false full-credit cases) and the reranker's ordering.

## Rerunning the old end-to-end evaluation

The evaluation that produced the README tables ran inside the earlier ClasslyAI application (tutor, retrieval, quiz drafting, assignment checker). That code was removed from the main tree when the repository was untangled. The complete, runnable version is kept at the git tag `classlyai-snapshot`: check it out and run `npm run eval:models --prefix server`.

## Training budget

The owner authorized a cumulative **$1** for Runpod training and related resources.

- Spent so far: about **$0.69** by account balance ($11.2903 at the start of the work, $10.5973 at the end of the last run, including a trickle from another project's volume). About **$0.31** of the cap remains. Check the balance before renting anything.
- History: a $0.0006 CPU run, then two GPU-pod sessions (one wasted on a broken ONNX export), then the sentence-level reranker run: a $0.13 per hour community pod for about seven minutes. A first attempt of that run landed on a $0.89 per hour secure-cloud card and was terminated within seconds.
- Training here is CPU-bound (CUDA never initialises in these containers). Ask for the cheapest community card and set `cloudType` to `COMMUNITY`.
- All pods created for this work were terminated. No volume or endpoint of ours remains. An unrelated exited pod and 10 GB volume on the same account belong to another project and were left alone.
- Use low or medium reasoning effort for any delegated agent that helps with training.

## Retraining

Retraining is manual and gated, never live. The intended loop: instructors review auto-marked answers, the reviewed labels are exported, `train.py` retrains from train and dev data only, and the blind set is used only to compare against the previous model. A reviewed-label export existed in the earlier application; it needs to be rebuilt against the new database.
