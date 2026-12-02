FROM denoland/deno:alpine
WORKDIR /app
COPY main.ts /app/main.ts
ENV PORT=7860
EXPOSE 7860
CMD ["run","--allow-net","--allow-env","/app/main.ts"]
