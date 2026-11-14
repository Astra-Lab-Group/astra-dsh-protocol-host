# AGENTS.local.md — 私有层（仅 L1 可见）

本文件承载不能进入公开层级的操作事实；公开投影必须整体剔除本文件。

## 远端

| 名称 | 地址 | 角色 |
|:--|:--|:--|
| origin | ssh://git@ds425plus.nb.internal:3022/alrcatraz/astra-dsh-protocol-host.git | 唯一远端（NAS Forgejo，P0/P1/P2 寻址见 sdwan-lifecycle） |

## 机器与路径

| 项 | 值 |
|:--|:--|
| 开发副本 | BC01 `~/Projects/dsh-projects/astra-dsh-protocol-host` |
| 上游设计文档 | astra-harness 仓 `docs/design/protocol-host.md` |
| 部署形态 | astra-harness 的 `dsh plugin add`（尚未接线） |

## 身份

repo-local 钉死：`Alrcatraz <alrcatraz@gmx.com>`，signingkey
`B01ECDF27D2D156D`，commit/tag.gpgsign=true。无 agent 身份提交。
