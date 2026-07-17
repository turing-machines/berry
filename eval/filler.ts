// The filler corpus: ordinary work that grows the working memory honestly.
//
// Each item is a real small task on a topic unrelated to every fact, so
// the compaction's projection has genuine work to compete with — a summary
// that keeps everything keeps nothing. The asks request ~200-word
// answers: the working memory grows mostly from the model's own output, which
// is how real conversations grow. Deterministic order; the schedule in
// run.ts interleaves these between fact seeds so facts spread across
// episodes instead of clustering in the first one.
export const FILLERS = [
    'Explain in about 200 words how a bloom filter works and when a false positive is acceptable.',
    'Write about 200 words comparing optimistic and pessimistic locking for a junior engineer.',
    'In about 200 words, explain what makes a good git commit message and why it matters months later.',
    'Describe in about 200 words how DNS resolution proceeds from typing a URL to getting an IP address.',
    'Explain in about 200 words the difference between latency and throughput, with one concrete example of trading one for the other.',
    'In about 200 words, explain why floating-point arithmetic surprises people, with one classic example.',
    'Write about 200 words on what an index does inside a relational database and when adding one hurts.',
    'Explain in about 200 words how TCP achieves reliable delivery over an unreliable network.',
    'In about 200 words, describe the actor model of concurrency and what problems it avoids by design.',
    'Explain in about 200 words what a memory leak looks like in a garbage-collected language and how it hides.',
    'Write about 200 words on why caching invalidation is considered hard, with one failure story shape.',
    'In about 200 words, explain the CAP theorem and what it does NOT say.',
    'Describe in about 200 words how public-key cryptography lets two strangers share a secret over a public channel.',
    'Explain in about 200 words what backpressure is in streaming systems and one way to apply it.',
    'In about 200 words, explain the difference between authentication and authorization with a hotel analogy.',
    'Write about 200 words on what makes code testable, and the single most common obstacle.',
    'Explain in about 200 words how a hash map degrades under bad hash functions and what saves it.',
    'In about 200 words, describe what happens during a TLS handshake at a level a curious PM would follow.',
    'Explain in about 200 words the idea of eventual consistency and one user-visible consequence of it.',
    'Write about 200 words on why premature optimization is warned against, and when the warning itself misleads.',
];
