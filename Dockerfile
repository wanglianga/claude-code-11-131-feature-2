# 一键启动：docker compose up --build
# 多阶段构建：Node 构建静态资源 -> nginx 托管
FROM node:22-alpine AS build
WORKDIR /app

# 优先利用层缓存拷贝依赖清单（.npmrc 配置了国内镜像源）
COPY package.json package-lock.json* .npmrc ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
