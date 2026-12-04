# skill使用范围控制器 · dsh-skill-scope

按工作区或会话隐藏 DSH 的技能，**不移动、不改写、不删除任何技能文件**。
被隐藏的技能在当前作用域里对模型和用户都"不存在"：模型目录里看不到它，
`skill` 工具也查不到它；换到别的工作区，一切照旧。

> By Eutha & 大肥鱼施工队 · ver 0.8

## 它解决什么

DSH 的技能按目录分层（项目 `.dsh/skills`、用户 `~/.dsh/skills`、插件自带…），
但"这个仓库里不需要那个技能"一直只能靠删文件或换 profile 解决。
本插件加了一个 rank 更小的技能 provider：对每个被隐藏的名字发一个同名影子条目，
两个调用面都关掉，于是合并时它稳稳压过真实的同名技能。文件一个字节都没动。

## 用法

1. 在左侧工作区列表里右键任意工作区。
2. 选「管理技能使用情况」。
3. 勾选 = 可用，取消勾选 = 在本工作区隐藏；切到「全局默认」标签可以改所有工作区的默认值。

改动立即写盘，下一次模型请求就按新规则执行，不需要重启。

## 作用域与优先级

```
会话覆盖  >  本工作区  >  全局默认
```

- 第一次修改某个工作区时，会把当时继承来的名单快照下来，之后全局再变也不影响它。
- 会话记录不会自动删除；列表里标灰的「已不存在」条目可以点底部的清理按钮移除。

## 自更新

页脚有「检查更新」按钮。只有你点它才会联网；发现新版本后按钮变成「更新到 vX」，
再点一次才会下载。下载会校验 sha256 与字节长度，通过后才替换插件目录，
旧版本留在 `<插件目录>.backup-<旧版本>` 里，随时可以手工回滚。

更新替换的是 Node 半边，**必须重启 DSH 才生效**。

## 卸载

从 profile 的 `dsh.profile.bundles` 里删掉 `dsh-skill-scope`，再删掉
`node_modules/dsh-skill-scope` 目录即可。技能文件从来没被改过，所以没有任何残留需要清理。
配置文件在 `~/.dsh/skill-scope/config.json`，可一并删除。

## 开发者

```bash
node tests/core.test.mjs     # 纯逻辑
node tests/host.test.mjs     # 宿主 + HTTP
node tests/client.test.mjs   # 客户端 bundle
node tests/update.test.mjs   # 更新通道
node tests/zip.test.mjs dist/dsh-skill-scope-<ver>.zip
python tools/release.py --version 0.2.0 [--publish]
```

MIT License.
