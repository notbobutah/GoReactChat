/**
 * The catalogue on /vectorplayground: the algorithms that take text to vector
 * database records and back, grouped by the job they do. `shown` says how the
 * page illustrates each one, so the list never claims a demo it does not have.
 */

export type Shown =
  | { kind: "used"; note: string } // what this page actually runs
  | { kind: "live"; section: "compare" | "map" | "quantize" } // computed live from the samples
  | { kind: "diagram" } // drawn, not run
  | { kind: "described" }; // listed for completeness

export type Algorithm = { name: string; summary: string; shown: Shown };
export type Group = { id: string; goal: string; question: string; algorithms: Algorithm[] };

export const CATALOG: Group[] = [
  {
    id: "embed",
    goal: "Turn text into vectors",
    question: "What numbers represent this text?",
    algorithms: [
      {
        name: "Bag of words / TF-IDF",
        summary: "Sparse vectors with one dimension per vocabulary word, weighted by how rare the word is. Matches words, not meaning.",
        shown: { kind: "live", section: "compare" },
      },
      {
        name: "BM25",
        summary: "The standard keyword-ranking function. TF-IDF with term saturation and document-length normalisation.",
        shown: { kind: "live", section: "compare" },
      },
      {
        name: "word2vec · GloVe · fastText",
        summary: "Static word embeddings: one fixed vector per word, learned from co-occurrence. A sentence is usually averaged, and “bank” means the same thing everywhere.",
        shown: { kind: "described" },
      },
      {
        name: "Sentence transformers (SBERT: all-MiniLM-L6-v2)",
        summary: "A transformer reads the whole sentence, so each token is read in context, then mean-pools the tokens into one dense vector. 384 dimensions here.",
        shown: { kind: "used", note: "The model this page runs (section 1)" },
      },
      {
        name: "E5 · BGE · GTE · Nomic, and hosted APIs (Voyage, OpenAI, Cohere)",
        summary: "Larger, newer dense embedders trained for retrieval, often with query/passage prefixes. Same idea as MiniLM with more capacity.",
        shown: { kind: "described" },
      },
      {
        name: "SPLADE",
        summary: "Learned sparse vectors: a transformer picks and weights vocabulary terms, including words the text never used. Works with keyword indexes.",
        shown: { kind: "described" },
      },
      {
        name: "ColBERT (late interaction)",
        summary: "Keeps one vector per token instead of one per text. Scores by matching each query token to its best document token. More precise, more storage.",
        shown: { kind: "described" },
      },
    ],
  },
  {
    id: "chunk",
    goal: "Split documents into records",
    question: "What is one row in the database?",
    algorithms: [
      { name: "Fixed-size chunks with overlap", summary: "Every N tokens, overlapping by M so a sentence cut at a boundary survives in one of them.", shown: { kind: "described" } },
      { name: "Recursive / structural splitting", summary: "Split on headings, then paragraphs, then sentences, until each piece fits. Keeps sections whole.", shown: { kind: "described" } },
      { name: "Semantic chunking", summary: "Embed each sentence and start a new chunk where similarity to the previous sentence drops.", shown: { kind: "described" } },
      { name: "One sentence per record", summary: "What this playground does: each sample is its own record.", shown: { kind: "used", note: "Each sample is one record" } },
    ],
  },
  {
    id: "compare",
    goal: "Measure closeness",
    question: "How similar are two vectors?",
    algorithms: [
      { name: "Cosine similarity", summary: "The angle between vectors, ignoring length. The default for text embeddings.", shown: { kind: "used", note: "Chroma collection space and every score on the page" } },
      { name: "Dot product (inner product)", summary: "Cosine times both lengths. Identical ranking to cosine when vectors are unit length, as these are.", shown: { kind: "live", section: "compare" } },
      { name: "Euclidean (L2) distance", summary: "Straight-line distance. For unit vectors it is √(2 − 2·cos), so it ranks the same as cosine too.", shown: { kind: "live", section: "compare" } },
      { name: "Hamming distance", summary: "Count of differing bits, for binary-quantized vectors. Very fast with CPU popcount.", shown: { kind: "live", section: "quantize" } },
    ],
  },
  {
    id: "index",
    goal: "Find neighbours fast",
    question: "How do you search millions without comparing all of them?",
    algorithms: [
      { name: "Flat (brute force)", summary: "Compare the query with every vector. Exact, and fine up to tens of thousands of vectors.", shown: { kind: "used", note: "What the in-browser comparisons below do" } },
      { name: "HNSW", summary: "A layered graph: sparse long-range links on top, dense local links below. Search descends greedily layer by layer.", shown: { kind: "diagram" } },
      { name: "IVF (inverted file)", summary: "Cluster the vectors with k-means, then search only the few clusters nearest the query.", shown: { kind: "live", section: "map" } },
      { name: "LSH", summary: "Random hyperplanes hash similar vectors into the same bucket. Simple, with weaker recall than graphs.", shown: { kind: "described" } },
      { name: "DiskANN · ScaNN", summary: "Graph and quantization indexes built for billions of vectors on SSD (DiskANN) or with learned quantization (ScaNN).", shown: { kind: "described" } },
    ],
  },
  {
    id: "compress",
    goal: "Store less",
    question: "How small can a vector get before search suffers?",
    algorithms: [
      { name: "Scalar quantization (int8)", summary: "Each float becomes one byte: about 4× smaller, usually with almost no change in ranking.", shown: { kind: "live", section: "quantize" } },
      { name: "Binary quantization", summary: "Keep only the sign of each dimension: 32× smaller. Usually re-scored with full vectors afterwards.", shown: { kind: "live", section: "quantize" } },
      { name: "Product quantization (PQ)", summary: "Split the vector into sub-vectors and store each as the id of its nearest learned centroid.", shown: { kind: "described" } },
      { name: "Matryoshka truncation", summary: "Models trained so the first N dimensions work alone. Cut 1024 dims to 256 and keep most of the quality. MiniLM is not trained this way.", shown: { kind: "described" } },
    ],
  },
  {
    id: "retrieve",
    goal: "Choose what to return",
    question: "Given neighbours, which results does the user see?",
    algorithms: [
      { name: "k-nearest neighbours", summary: "The top k by similarity. What every vector search starts from.", shown: { kind: "used", note: "Section 3, through Chroma" } },
      { name: "Hybrid search with reciprocal rank fusion (RRF)", summary: "Run keyword and dense search, then merge by rank: each list adds 1/(60 + rank).", shown: { kind: "live", section: "compare" } },
      { name: "Maximal marginal relevance (MMR)", summary: "Trade a little relevance for variety, so the top results are not five rewordings of one sentence.", shown: { kind: "live", section: "compare" } },
      { name: "Cross-encoder reranking", summary: "A second model reads query and candidate together and re-scores the top few. Slower and more accurate.", shown: { kind: "described" } },
      { name: "Metadata filtering", summary: "Restrict by fields (date, author, tenant) before or during the vector search.", shown: { kind: "used", note: "Chroma's $contains flags exact matches in section 3" } },
    ],
  },
  {
    id: "use",
    goal: "Use the vectors for other jobs",
    question: "What else do embeddings do besides search?",
    algorithms: [
      { name: "Clustering (k-means)", summary: "Group samples by topic without labels.", shown: { kind: "live", section: "map" } },
      { name: "Near-duplicate detection", summary: "Flag pairs above a similarity threshold: reworded copies, repeated tickets.", shown: { kind: "live", section: "map" } },
      { name: "Dimensionality reduction (PCA · t-SNE · UMAP)", summary: "Project 384 dimensions to 2 so people can look at them. PCA is linear and fast. t-SNE and UMAP keep local neighbourhoods better.", shown: { kind: "live", section: "map" } },
      { name: "Classification and anomaly detection", summary: "Train a small classifier on the vectors, or flag points far from every cluster.", shown: { kind: "described" } },
      { name: "Retrieval-augmented generation (RAG)", summary: "Retrieve the closest chunks and give them to a language model as context, so its answer is grounded in your documents.", shown: { kind: "described" } },
    ],
  },
];
