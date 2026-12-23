# Curated regression datasets

These fixtures support offline retrieval, question answering and graph update tests. Each larger tier starts with the smaller tier's JSONL records. Use the expanded tier alone to run every case once.

| Tier | MuSiQue questions | LongMemEval questions | EMERGE passages |
| --- | ---: | ---: | ---: |
| [Smoke](smoke/) | 6 | 7 | 2 |
| [Core](core/) | 18 | 22 | 8 |
| [Expanded](expanded/) | 30 | 38 | 12 |

Each tier has `documents.jsonl`, `questions.jsonl`, `gold.jsonl` and `manifest.json`. Its `updates/` folder contains seed facts, incoming documents and expected graph changes. Join records by `scope`. Keep the answer keys out of model inputs. See [the corpus guide](../../benchmarks/Mixed-Corpus.md) for selection, evaluation, known overlap and rebuild instructions.

## Sources and attribution

The manifest records the original input hashes, dataset identifiers and case IDs. The terms below apply to their respective dataset components.

* **MuSiQue** by Harsh Trivedi, Niranjan Balasubramanian, Tushar Khot and Ashish Sabharwal. The [MuSiQue v1.0 answerable development split](https://github.com/StonyBrookNLP/musique) is distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This subset retains selected questions, answers, supporting paragraphs and distractors. We joined titles with paragraph text and added offsets and request metadata. Wikipedia passages are credited to the contributors of the articles named by their titles. [Research paper](https://aclanthology.org/2022.tacl-1.31/).
* **LongMemEval** by Di Wu, Hongwei Wang, Wenhao Yu, Yuwei Zhang, Kai-Wei Chang and Dong Yu. We selected questions, answers and a compact set of dated sessions from the [cleaned S split](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned), ordered sessions by time and serialized speaker turns into documents. The [upstream MIT license](https://github.com/xiaowu0162/LongMemEval/blob/main/LICENSE) is included below.
* **EMERGE** by Klim Zaporojets, Daniel Daza, Edoardo Barba, Ira Assent, Roberto Navigli and Paul Groth. The [evaluation dataset](https://huggingface.co/datasets/klimzaporojets/emerge-benchmark) and the derived update fixtures are shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). We selected passages and projected their labeled operations into seed facts, staging requests and answer keys. Credit for Wikipedia passages belongs to each article's contributors. See [selection and article attribution](../../benchmarks/Mixed-Corpus.md#attribution).

## LongMemEval license notice

```text
MIT License

Copyright (c) 2024 Di Wu

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
