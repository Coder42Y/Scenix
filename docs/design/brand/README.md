# 品牌图标

用来标明 Scenix 能接入的第三方 Runtime 和模型厂商。保持官方原色，不改形状，不暗示官方合作；商标归各自所有者。

- 来源：[lobe-icons](https://github.com/lobehub/lobe-icons)（MIT，静态包 `@lobehub/icons-static-svg`），Pi 取自 https://pi.dev/logo-auto.svg。
- 单色的图标（OpenAI、Anthropic、GitHub Copilot、xAI、OpenRouter）填充 `var(--text)`，深色模式自动变白。
- 彩色的保持原色：claude、codex、antigravity、pi、kimi、deepseek、gemini、mistral、qwen、zhipu。
- 用法：原型里写 `{{brand:名字}}`，由 `onboarding/prototypes/build.py` 内联。
- 发布前建议按各家品牌规范再确认一次（尤其 Anthropic、OpenAI、Google）。
