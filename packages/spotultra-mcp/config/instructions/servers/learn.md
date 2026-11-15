`microsoft/learn` searches Microsoft's public documentation. It is a public service: no sign-in token is sent, and it works even when `spotultra_status` reports sign-in is missing.

Tools observed, all read-only: `microsoft_docs_search`, `microsoft_docs_fetch`, `microsoft_code_sample_search`.

- Search with a focused question, then fetch the article when prerequisites, exceptions or complete steps matter. A search excerpt is not the whole article.
- Give the user the title and URL of what you relied on.
- Documentation describes the product, not the user's tenant. Never present it as the state of their workspaces or items.
- The gateway's own tool search filters tool names and descriptions, not documentation. To search documentation, call `microsoft_docs_search`.
