Keeps one HTTP method: GET, POST, PUT, PATCH, DELETE or HEAD. Any case.

```
{"provider":"fabric","method":"DELETE"}      every Fabric delete, by domain
{"area":"report-export","method":"POST"}     what starts an export
```

Method does not decide whether an operation changes data: some POST operations only read. Use effect for that.
