Keeps one domain. Use a `domains[].id` from an earlier reply.

```
{"provider":"power-bi","domain":"semantic-models"}
{"provider":"fabric","domain":"Lakehouse"}      matches lakehouse
```

Case, spaces and separators are ignored. A domain id can exist under several providers (reports is in fabric and power-bi), so add provider to keep one.
