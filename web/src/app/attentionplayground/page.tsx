import type { Metadata } from "next";
import Link from "next/link";

import { AttentionPlayground } from "@/components/attention/attention-playground";
import { MODEL } from "@/lib/vectors";

export const metadata: Metadata = {
  title: "Attention playground",
  description:
    "See which words a transformer looks at: the real attention weights of all-MiniLM-L6-v2, head by head.",
};

// A static shell: the weights are fetched in the browser.
export default function AttentionPlaygroundPage() {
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
            href="/vectorplayground"
            className="text-black/50 hover:text-black dark:text-white/50 dark:hover:text-white"
          >
            vector playground →
          </Link>
        </div>
        <h1 className="text-2xl font-medium">Attention playground</h1>
        <p className="max-w-3xl text-sm leading-relaxed text-black/70 dark:text-white/70">
          A token&rsquo;s vector starts out the same in every sentence.{" "}
          <em>Attention</em> is how a transformer fixes that: in every layer,
          each word looks at the other words, decides how much each one matters,
          and mixes them into its own vector. These are the real attention
          weights of <code className="font-mono">{MODEL}</code>, the model
          behind the vector playground, for whatever sentence you type.
        </p>
      </header>

      <AttentionPlayground />
    </main>
  );
}
