`read` keeps operations that change nothing. `write` keeps operations that create, update, delete or start a job, such as an export. Any case.

```
{"provider":"power-bi","effect":"read"}
{"provider":"fabric","domain":"warehouse","effect":"write"}
```

Effect is set per operation, independent of method: a POST can be read.
