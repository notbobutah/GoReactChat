import type { Metadata } from "next";
import Link from "next/link";

import { VectorPlayground } from "@/components/vectors/vector-playground";
import { DIMENSIONS, MODEL } from "@/lib/vectors";

export const metadata: Metadata = {
  title: "Vector playground",
  description:
    "Turn sentences into embedding vectors, store them in an in-memory ChromaDB, and search them by meaning.",
};

// A static shell: samples are fetched in the browser, so the page prerenders at
// build time without reaching the API.
export default function VectorPlaygroundPage() {
  return (
    <main className="mx-auto w-full max-w-4xl space-y-8 px-6 py-10">
      <header className="space-y-3">
        <div className="flex flex-wrap gap-4 text-xs">
          <Link
            href="/"
            className="text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
          >
            ← back to the chat
          </Link>
          <Link
            href="/attentionplayground"
            className="text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
          >
            attention playground →
          </Link>
        </div>
        <h1 className="text-2xl font-medium">Vector playground</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-black/70 dark:text-white/70">
          Each sentence is split into WordPiece tokens and run through{" "}
          <code className="font-mono">{MODEL}</code>, a sentence-transformer
          that mean-pools its output into one {DIMENSIONS}-dimensional unit
          vector. Vectors are stored in an in-memory ChromaDB collection, and
          search ranks every sample by cosine similarity to the query, so “pet”
          finds the cat and the kitten without either word in common.
        </p>
        <p className="text-xs text-black/50 dark:text-white/50">
          The store is shared by everyone viewing this page and is cleared
          whenever the server restarts.
        </p>
      </header>

      <VectorPlayground />
    </main>
  );
}
