# 贡献指南

感谢你对 `dsh-wechat-curator` 的关注。参与本项目请遵守[行为准则](./CODE_OF_CONDUCT.md)。

## 本地验证

从已核验的本地检出开始，不要安装 npm 上的同名第三方包。按 [README](./README.md) 选择 Node 版本：

```sh
npm ci --ignore-scripts
npm run check
npm run lint
npm run test:coverage
npm run build
npm run pack:check
```

使用 Node ESM 和 `node:test`；新增逻辑应覆盖正常、失败和权限边界，保持行覆盖率不低于 81%。Host 修改还需按 [README](./README.md) 运行 `npm run test:host`。测试只绑定回环及使用临时状态文件，不连接真实 RSS、模型或 OneBot，不使用生产凭证。

## 提交评审

新开分支；说明改动原因、影响和测试证据。涉及配置、命令或模型路径的改动需更新 [README](./README.md)，显著变化记入 [CHANGELOG](./CHANGELOG.md)。提交消息建议使用 [Conventional Commits](https://www.conventionalcommits.org/)。提交问题或日志时请去掉 token、群号和内部地址。

手动工作流只验证并上传 Actions 制品，不发布 npm 包或 GitHub Release。
