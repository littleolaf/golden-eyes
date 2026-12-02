# 黄金眼

黄金眼用于持续跟踪工商银行的如意金积存和积存金报价。服务可放在 NAS 或常开的电脑上，后台定时查价、保存历史，并在达到设定条件时发送邮件。

## 主要功能

- **金价监控**显示最新报价、价格走势和最近查价状态，也可手动查价。
- **历史记录**按产品查看走势图和查询明细，明细可导出为 CSV。
  - 如意金积存提供 1 个月、3 个月、1 年、3 年和 5 年走势，使用每天北京时间 09:00 后的首笔成功报价。明细保留最近 10 次变价。
  - 积存金提供分时图及日、周、月 K 线，可切换主动积存价、赎回价和定投价。当日保留全部成功查询，往日保留每日行情。
- **价格提醒**分别设置低价买入和高价赎回，支持连续追踪和一次性到价提醒。触发记录显示当时的价格和邮件状态。
- **系统设置**调整自动查价间隔，配置邮件，查看和维护本地数据。

## 本地运行

安装 Node.js 24（最低 24.11.0），在项目目录运行以下命令。

```sh
npm ci
npm run dev
```

首次启动默认每分钟查询两种产品，间隔可在「系统设置 → 自动查价」调整。启动后访问 [localhost:3000](http://localhost:3000)。

## 配置价格提醒

1. 在「系统设置 → 邮件通知」填写寄件邮箱，再按邮箱服务商的说明配置邮件服务器、端口、加密方式和登录信息。收件地址每行一个，也可用逗号分隔。多个地址使用密送。保存后发送测试邮件，在各收件箱确认。
2. 在「价格提醒」选择产品和方向。低价买入关注买入价（积存金使用主动积存价），高价赎回关注赎回价。
   - **连续追踪**在买入价跌破底价或赎回价超过高价基准时提醒，并把基准更新为这次报价。暂停时保留基准，恢复后继续追踪。
   - **一次性到价**在买入价不高于目标价或赎回价不低于目标价时提醒一次。达标后可手动再次启用。

同一次查询命中多条规则时合发一封邮件。发件人显示为「金价提醒小助手」，正文包含采集时间（北京时间）、产品、买入价和赎回价。

## NAS 部署

绿联 DXP4800 Plus 使用 Intel 处理器，打包时选 `linux/amd64`。Node.js 和应用都随镜像提供，NAS 上只需安装 UGOS Pro 的「Docker」应用。 [DXP4800 Plus 规格](https://ai.ugreen.com/products/ugreen-nasync-dxp4800-plus-nas-storage)

### 打包镜像

在电脑上打开 Docker Desktop，使用 Linux 容器模式。在项目目录执行以下两条命令。

```powershell
docker buildx build --platform linux/amd64 --load -t golden-eyes:nas-v3 .
docker image save -o golden-eyes-amd64-v3.tar golden-eyes:nas-v3
```

### 导入绿联 NAS

1. 用 NAS 的「文件管理」上传 `golden-eyes-amd64-v3.tar`。打开「Docker → 镜像 → 本地镜像 → 添加镜像 → 从 NAS 导入」，选择该文件。 [绿联镜像导入说明](https://support.ugnas.com/detail/article/zh-CN/290)
2. 在「Docker → 项目」创建 `golden-eyes`，粘贴项目配置并点击「立即部署」。已有项目可以在原项目中将镜像改为 `golden-eyes:nas-v3`，继续使用已有的 `data` 挂载。 [compose.yaml](compose.yaml) · [绿联 Compose 指南](https://support.ugnas.com/detail/article/zh-CN/411)
3. 在浏览器访问 `http://NAS的局域网IP:3333`。如果 NAS 的 3333 端口已占用，修改 Compose 端口映射左侧的数字，并用新端口访问。

`./data:/app/data` 把绿联 Docker 项目下的 `data` 目录挂载给容器。数据库和升级备份分别保存在 `data/golden_eyes.sqlite3` 和 `data/backups/`。镜像启动时会准备数据库所需的写权限，并以非 root 帐号运行服务。如日志仍提示目录不可写，在绿联 Docker 内核对容器的 `/app/data` 是否映射到预期的文件夹，并检查是否设为读写。 [绿联挂载权限说明](https://support.ugnas.com/detail/article/zh-CN/356)

从 UGREENlink 远程打开容器时，应用会识别浏览器的同源提交。如果代理省略了浏览器的同源标记，可在 Docker 项目的 `environment` 中将 `GOLDEN_EYES_PUBLIC_ORIGIN` 设为浏览器地址栏显示的外网网址。

## 项目结构

```text
app/                  网页布局、组件和样式
  pages/              金价监控、价格提醒、历史记录和系统设置
  composables/        行情加载与图表数据处理
server/
  api/                页面使用的报价、提醒和设置接口
  services/           查价、调度、提醒判断和邮件发送
  database/           数据保存、行情归档和数据库升级
shared/               产品定义、行情计算、格式与校验
data/                 本地运行时生成的数据库和升级备份
tests/                报价、提醒、邮件与存储测试
docs/                 接口、界面和验收说明
public/               网站图标等静态资源
Dockerfile            Linux 镜像构建配置
compose.yaml          NAS 上的启动、端口和数据保存配置
```

## 开发参考

`npm test` 使用临时数据库和模拟邮件执行自动测试。相关文档包括 [接口说明](docs/接口说明.md)、[界面设计](docs/界面设计.md)、[验收说明](docs/验收说明.md) 和 [第三方许可](docs/第三方许可/liquid-glass-react.txt)。
