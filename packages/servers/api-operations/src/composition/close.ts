export function composeClose(
  closeChild: (abortWorkers: boolean) => Promise<void>,
  release: () => void | Promise<void>,
): (abortWorkers?: boolean) => Promise<void> {
  let lastChild: Promise<void> | undefined;
  let closing: Promise<void>;
  let pending = false;

  return (abortWorkers = true) => {
    let child = closeChild(abortWorkers);
    if (pending || child === lastChild) return closing;
    pending = true;
    closing = (async () => {
      let failure: { error: unknown } | undefined;
      try {
        do {
          lastChild = child;
          try {
            try { await child; }
            finally { await release(); }
          } catch (error) { failure = { error }; }
          child = closeChild(false);
        } while (child !== lastChild);
        if (failure) throw failure.error;
      } finally { pending = false; }
    })();
    return closing;
  };
}
