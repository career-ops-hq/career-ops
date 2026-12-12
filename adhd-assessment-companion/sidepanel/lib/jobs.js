// Latest-wins job tokens for async UI work.
//
// Pattern borrowed from the studied repos (their processing helpers cancel
// superseded requests with AbortController). In a Chrome side panel the
// equivalent is a monotonically increasing token: every new job (grab
// selection, read-aloud) invalidates all older ones, and each async step
// checks it is still the latest before touching the UI or storage.

export class JobTracker {
  constructor() {
    this.current = 0;
  }

  begin() {
    this.current += 1;
    return this.current;
  }

  invalidate() {
    this.current += 1;
    return this.current;
  }

  isLatest(jobId) {
    return jobId === this.current;
  }

  get latest() {
    return this.current;
  }
}
