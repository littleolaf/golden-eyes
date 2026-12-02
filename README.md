# Golden Eyes

[简体中文](README.zh-CN.md)

Golden Eyes tracks the prices of two gold products from the Industrial and Commercial Bank of China (ICBC), 如意金积存 and 积存金. Run it on a NAS or an always-on computer to check prices automatically, keep a quote history, and get an email when a price alert triggers.

![Golden Eyes price monitoring dashboard](docs/images/dashboard.png)

## Features

- **Price monitoring** shows the latest quotes, price trends, and the status of the most recent check. You can also check for a new quote manually.
- **History** shows charts and quote records for each product. You can export the records as a CSV file.
  - For **如意金积存**, the chart uses the first successful quote at or after 09:00 Beijing time each day. It offers views for 1 month, 3 months, 1 year, 3 years, and 5 years. The quote table keeps the ten most recent price changes.
  - For **积存金**, you can view an intraday chart or daily, weekly, and monthly candlesticks. The charts support active purchase, redemption, and recurring purchase prices. The app keeps every successful quote for the current day and daily summaries for earlier dates.
- **Price alerts** include trailing and one-time alerts for low buy prices and high redemption prices. The alert log records the triggering quote and email delivery status.
- **Settings** let you adjust the automatic check interval, configure email notifications, and manage local data.

## Run locally

Use Node.js 24.11.0 or a later 24.x release. Run these commands from the project directory.

```sh
npm ci
npm run dev
```

A fresh installation checks both products once a minute. You can change the interval under **Settings → Automatic price checks** (系统设置 → 自动查价). Open the dashboard at [localhost:3000](http://localhost:3000).

## Set up price alerts

1. Open **Settings → Email notifications** (系统设置 → 邮件通知). Enter the sender's email address and follow your mail provider's instructions for the server, port, encryption, and sign-in details. Enter one recipient per line or separate addresses with commas. The app uses Bcc when sending to multiple recipients. Save the configuration and send a test email to check each inbox.
2. Open **Price alerts** (价格提醒) and choose a product and direction. Low-buy alerts monitor the buy price, which is the active purchase price for 积存金. High-redemption alerts monitor the redemption price.
   - **Trailing alerts** trigger when the buy price falls below its baseline or the redemption price rises above its baseline. The triggering quote becomes the new baseline. You can pause tracking and resume from that baseline.
   - **One-time alerts** trigger when the buy price reaches the target or falls below it, or when the redemption price reaches the target or rises above it. You can re-enable an alert after it triggers.

If one price check triggers several rules, the app sends one email. The sender appears as 「金价提醒小助手」, and the message includes the quote time in Beijing time, the product, the buy price, and the redemption price.

## Deploy to a NAS

Use a `linux/amd64` image for the Intel-based UGREEN DXP4800 Plus. The image includes the application and Node.js. Install the Docker app on your UGOS Pro NAS.

### Build the image

Open Docker Desktop on your computer in Linux container mode. Run these commands from the project directory.

```powershell
docker buildx build --platform linux/amd64 --load -t golden-eyes:nas-v3 .
docker image save -o golden-eyes-amd64-v3.tar golden-eyes:nas-v3
```

### Import the image on UGREEN NAS

1. Upload `golden-eyes-amd64-v3.tar` with the NAS File Manager. Open **Docker → Images → Local Images → Add Image → Import from NAS**, then select the file. [UGREEN image import guide](https://support.ugnas.com/detail/article/zh-CN/290)
2. Under **Docker → Projects**, create a project named `golden-eyes`, paste the Compose configuration, then select **Deploy Now**. To update an existing project, change the image to `golden-eyes:nas-v3` and use the existing `data` mount. [compose.yaml](compose.yaml) · [UGREEN Compose guide](https://support.ugnas.com/detail/article/zh-CN/411)
3. Open `http://<NAS-LAN-IP>:3333` in your browser. If port 3333 is already in use, change the number on the left side of the port mapping in Compose and open the new port.

The `./data:/app/data` mount uses the `data` folder in your Docker project. The database is stored at `data/golden_eyes.sqlite3`, with upgrade backups under `data/backups/`. At startup, the image prepares the database directory for writes and runs the service as a non-root user. If the log reports a write-permission error, check that `/app/data` points to the intended folder and is mounted with read and write access. [UGREEN mount permission guide](https://support.ugnas.com/detail/article/zh-CN/356)

When you open the app remotely through UGREENlink, the app recognizes same-origin submissions from the browser. If the proxy drops that browser header, set `GOLDEN_EYES_PUBLIC_ORIGIN` under `environment` in your Docker project to the external URL shown in your address bar.

## Project layout

```text
app/                  Layouts, components, and styles
  pages/              Monitoring, alerts, history, and settings
  composables/        Quote loading and chart data processing
server/
  api/                Quote, alert, and settings endpoints
  services/           Quote checks, scheduling, alert rules, and email delivery
  database/           Data storage, price archives, and database migrations
shared/               Product definitions, price calculations, formatting, and validation
data/                 Database and upgrade backups created when running locally
tests/                Tests for quotes, alerts, email, and storage
docs/                 API reference, design notes, and acceptance checklist
public/               Static assets such as the site icon
Dockerfile            Linux image build configuration
compose.yaml          Service, port mapping, and data mount for NAS deployment
```

## Development reference

The `npm test` suite uses temporary databases and simulated email delivery.

[API reference](docs/接口说明.md) · [Interface design](docs/界面设计.md) · [Acceptance checklist](docs/验收说明.md) · [Third-party license](docs/第三方许可/liquid-glass-react.txt)
