# Sandbox images

Images for `smartflows implement`. What the sandbox protects, and what it does not, is in [Sandboxing](https://github.com/iSerter/smartflows/blob/main/docs/dev-guide/sandboxing.md).

| Backend | Guide | Status |
|---|---|---|
| Docker | [docker-README.md](docker-README.md) | Isolation and cleanup tested on a Mac. Not tested on Linux |
| Tart | [tart-README.md](tart-README.md) | Not yet run on a real installation |

```bash
smartflows sandbox build --backend docker
smartflows doctor
```

`install-toolchain.sh` and `bin/` are shared by both images.
