---
sdk: docker
app_port: 7860
pinned: false
---

# vless-ws relay (Deno on HF Spaces)

CF Pages 直连只有 0.9MB/s，这个是备选：容器内跑 Deno，WS -> 原始 TCP 中继。
