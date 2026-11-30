"""The attention half of vectorlab: what all-MiniLM-L6-v2 looks at.

The embedding model behind /vectorplayground is a six-layer transformer with
twelve attention heads per layer. In every head, each token scores every other
token (query · key / √d), softmaxes the scores into weights that sum to one,
and takes that weighted mix of the others' value vectors. /attentionplayground
shows those weights, the real ones, for any sentence a visitor types.

The ONNX export Chroma ships only returns the final hidden state. The weights
are still computed inside it — each layer has one Softmax node over the
[batch, head, query, key] scores — so this module loads the same model.onnx,
promotes those six Softmax outputs (and each layer's hidden state) to graph
outputs, and runs it in its own onnxruntime session. Nothing is retrained or
approximated: the numbers are the ones the embedding is built from.
"""

from __future__ import annotations

import os
from typing import Any

import numpy as np
import onnx
import onnxruntime as ort
from tokenizers import Tokenizer

LAYERS = 6
HEADS = 12

# The model attends over at most 512 tokens; the page draws a token × token grid
# for each of 72 heads, so it is kept to what fits on screen and in a response.
MAX_ATTENTION_TOKENS = 32
MAX_CONTEXT_TEXTS = 4

_SOFTMAX = "/encoder/layer.{}/attention/self/Softmax_output_0"
# The output of layer i (after its feed-forward block and LayerNorm). Layer 6's
# is the graph's own last_hidden_state.
_HIDDEN = "/encoder/layer.{}/output/LayerNorm/Add_1_output_0"
# The token's row of the embedding table: the vector a word has before any
# attention, identical wherever the word appears.
_WORD = "/embeddings/word_embeddings/Gather_output_0"


def cpu_threads() -> int:
    """Threads for ONNX Runtime: the container's CPU limit, not the node's cores.

    ORT sizes its pool from the cores it can see. In a pod limited to one CPU
    on a four-core node that is four threads sharing one CPU's quota, and CFS
    throttling turns them into a stall: indexing lumid's 1,353 passages took
    nine minutes that way. VECTORLAB_THREADS overrides.
    """
    if v := os.environ.get("VECTORLAB_THREADS", "").strip():
        return max(1, int(v))
    try:  # cgroup v2: "<quota> <period>" or "max <period>"
        quota, period = open("/sys/fs/cgroup/cpu.max").read().split()
        if quota != "max":
            return max(1, int(int(quota) // int(period)))
    except (OSError, ValueError):
        pass
    return max(1, len(os.sched_getaffinity(0)))


def session_options() -> ort.SessionOptions:
    opts = ort.SessionOptions()
    opts.log_severity_level = 3
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.intra_op_num_threads = cpu_threads()
    opts.inter_op_num_threads = 1
    return opts


class AttentionModel:
    def __init__(self, model_dir: str) -> None:
        graph = onnx.load(os.path.join(model_dir, "model.onnx"))
        extra = [_SOFTMAX.format(i) for i in range(LAYERS)]
        extra += [_HIDDEN.format(i) for i in range(LAYERS - 1)]
        extra.append(_WORD)
        have = {o for n in graph.graph.node for o in n.output}
        missing = [name for name in extra if name not in have]
        if missing:  # a different export; better to fail at boot than to show wrong numbers
            raise RuntimeError(f"model.onnx has no tensors named {missing}")
        for name in extra:
            graph.graph.output.append(onnx.ValueInfoProto(name=name))
        # A second copy of the model sits beside Chroma's; without the arena
        # it costs the weights and little more, which keeps the pod in budget.
        opts = session_options()
        opts.enable_cpu_mem_arena = False
        self.session = ort.InferenceSession(graph.SerializeToString(), opts, providers=["CPUExecutionProvider"])
        del graph
        self.outputs = [o.name for o in self.session.get_outputs()]

        # Chroma's tokenizer pads to 256; here every token shown must be real.
        self.tokenizer = Tokenizer.from_file(os.path.join(model_dir, "tokenizer.json"))
        self.tokenizer.no_padding()
        self.tokenizer.enable_truncation(512)

    def _run(self, text: str) -> tuple[list[str], dict[str, np.ndarray]]:
        enc = self.tokenizer.encode(text)
        ids = np.array([enc.ids], dtype=np.int64)
        values = self.session.run(
            None,
            {"input_ids": ids, "attention_mask": np.ones_like(ids), "token_type_ids": np.zeros_like(ids)},
        )
        return list(enc.tokens), {name: v[0] for name, v in zip(self.outputs, values)}

    def tokens(self, text: str) -> list[str]:
        return list(self.tokenizer.encode(text).tokens)

    def attention(self, text: str) -> dict[str, Any]:
        """Every head's weights, as integers in thousandths.

        weights[layer][head][i][j] is how much token i draws from token j; each
        row sums to ~1000. Thousandths keep a 32-token response near 250KB
        where floats would be several times that, and nothing on the page can
        show a difference smaller than 0.001.
        """
        tokens, out = self._run(text)
        truncated = len(tokens) > MAX_ATTENTION_TOKENS
        if truncated:
            # Keep [SEP] so the sentence still ends the way the model saw it.
            # The weights are from the full sentence, cropped, so a cropped row
            # can sum to a little less than 1000.
            keep = list(range(MAX_ATTENTION_TOKENS - 1)) + [len(tokens) - 1]
        else:
            keep = list(range(len(tokens)))
        idx = np.array(keep)
        weights = np.stack([out[_SOFTMAX.format(i)] for i in range(LAYERS)])  # [L, H, n, n]
        weights = weights[:, :, idx][:, :, :, idx]
        return {
            "text": text,
            "tokens": [tokens[i] for i in keep],
            "layers": LAYERS,
            "heads": HEADS,
            "truncated": truncated,
            "weights": np.rint(weights * 1000).astype(int).tolist(),
        }

    def contextual(self, texts: list[str], word: str) -> dict[str, Any]:
        """The same word in several sentences, compared layer by layer.

        Before attention a word is one row of the embedding table, so every
        occurrence is the same vector (similarity 1). Each layer mixes in the
        rest of its sentence, and the occurrences drift apart by how different
        their contexts are.
        """
        target = word.strip().lower()
        pieces = self.tokenizer.encode(target, add_special_tokens=False).tokens
        if len(pieces) != 1:
            raise ValueError(
                f"“{word}” is split into {len(pieces)} pieces ({' '.join(pieces)}); pick a word that is a single token"
            )
        piece = pieces[0]

        sentences: list[dict[str, Any]] = []
        stages: list[list[np.ndarray]] = [[] for _ in range(LAYERS + 1)]
        for text in texts:
            tokens, out = self._run(text)
            if piece not in tokens:
                raise ValueError(f"“{text}” does not contain the token “{piece}”")
            at = tokens.index(piece)
            sentences.append({"text": text, "tokens": tokens, "index": at})
            stages[0].append(out[_WORD][at])
            for i in range(LAYERS - 1):
                stages[i + 1].append(out[_HIDDEN.format(i)][at])
            stages[LAYERS].append(out["last_hidden_state"][at])

        def similarities(vectors: list[np.ndarray]) -> list[list[float]]:
            m = np.stack(vectors).astype(np.float64)
            m = m / np.linalg.norm(m, axis=1, keepdims=True)
            return np.round(m @ m.T, 4).tolist()

        return {
            "word": piece,
            "sentences": sentences,
            "stages": [
                {"label": "word embedding" if i == 0 else f"layer {i}", "similarity": similarities(v)}
                for i, v in enumerate(stages)
            ],
        }
