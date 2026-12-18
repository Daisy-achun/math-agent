# Coco（数学系学习助手）正式部署说明

这是**产品包**，只含产品网页和它需要的后端：

- 没有调试台（`/debug`）和挑形象的页面（`/pets`）。
- 没有改设置、看或改提示词、列工具的接口，访问这些地址都返回 404。访问者改不了模型配置，拿不到你的密钥，也改不了 Coco 的提示词。
- 没有离线演示模式，回答一律来自你配置的真实模型。
- 出错时，用户只看到“Coco 这会儿有点忙”这类提示；原始报错写进服务器日志，留给你排查。
- 包里的 `app/_product.py` 让程序一律以产品模式运行，不受环境变量影响。

调试台只在你自己电脑上的源码目录里用。

## 1. 安装

需要 Python 3.13（开发和测试用的版本）。

```bash
cd math-agent
python3 -m venv .venv
. .venv/bin/activate
pip install -r requirements.txt
```

## 2. 配置

```bash
cp .env.example .env
```

打开 `.env`，填好 `OPENAI_API_KEY`（模型名已经填了 `deepseek-flash`，和本机一致；要换再改），其余照注释按需改。`.env` 里有密钥，权限设成只有自己能读：

```bash
chmod 600 .env
```

## 3. 启动

```bash
python -m app --host 127.0.0.1 --port 8000
```

只监听本机，外面通过 nginx 访问（见第 4 节）。不要用 `--host 0.0.0.0` 直接对外。

如果模型没配全（缺 `OPENAI_BASE_URL`、`OPENAI_MODEL`、`OPENAI_API_KEY` 中的任何一项），程序会在启动时列出缺了什么，然后退出，不会带着错误的配置上线。
配置只认 `.env` 和系统环境变量。即使目录里有 `data/settings.json`，也不会读。

启动后在服务器上检查一下：

```bash
curl -s http://127.0.0.1:8000/api/health
```

返回里应该有 `"product_mode": true`。再确认调试台不存在：

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8000/debug
```

应该是 404。

### 用 systemd 常驻（可选）

`/etc/systemd/system/math-agent.service`：

```ini
[Unit]
Description=Coco math study assistant
After=network.target

[Service]
User=mathagent
WorkingDirectory=/opt/math-agent
ExecStart=/opt/math-agent/.venv/bin/python -m app --host 127.0.0.1 --port 8000
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now math-agent
```

## 4. nginx 与 HTTPS

对话是流式输出（SSE），nginx 不能缓冲，超时也要放长。证书可以用 Let's Encrypt（certbot）申请。

```nginx
# 每个 IP 每分钟最多发 10 条消息，防止有人刷你的模型余额
limit_req_zone $binary_remote_addr zone=coco_chat:10m rate=10r/m;

server {
    listen 443 ssl;
    server_name 你的域名;
    # ssl_certificate / ssl_certificate_key 由 certbot 填写

    client_max_body_size 45m;          # 上传学习资料（程序里的上限是 40 MB）、拍照提问

    location /api/chat {
        limit_req zone=coco_chat burst=5 nodelay;
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }
}
```

两个 `proxy_set_header` 都要有：
- `Host`：程序靠它判断请求是否来自自己的页面，少了它，发消息会被拒绝。
- `X-Forwarded-Proto`：程序靠它知道外面用的是 HTTPS，用户身份的 cookie 才会加上 Secure。

## 5. 上线前要知道的

- **用户身份**：每个浏览器第一次打开时，会分到一个随机的用户身份（存在 cookie 里），各自的对话、档案、记忆互相看不到。
  - 没有登录：清掉 cookie、换浏览器或换设备，就找不回原来的数据。
- **没有登录也意味着**：拿到网址的人都能用，所有用量都算在你的 DeepSeek 账户上，建议：
  - 在 DeepSeek 控制台设好余额提醒；
  - 用上面 nginx 配置里的限流。
- **math_compute**：会执行模型写的代码，不是严格的安全沙箱。见 `.env.example` 里的说明。
- **交互页面**：模型生成的交互页面和主站在同一个域名下，已经用 CSP 沙箱隔开，拿不到主界面的数据。用户多了以后，建议换到单独的域名。
- **心理危机的回应**：提示词里没有写具体的心理援助热线号码。核实后补进 `prompts/system.md` 的“边界”一节；上线前用真实模型试一次用户说想伤害自己时的回应。
- **备份**：数据目录（默认 `data/`）里是所有用户的数据，要定期备份。

## 6. 更新

1. 在源码目录里重新打包：`python scripts/pack_product.py`。
2. 在服务器上用新包里的文件覆盖程序目录，保留 `.env` 和 `data/`。
3. 重启服务。
