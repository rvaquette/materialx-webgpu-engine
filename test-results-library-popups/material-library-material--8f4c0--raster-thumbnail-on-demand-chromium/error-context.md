# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: material-library.spec.ts >> material library renders a 64-pixel raster thumbnail on demand
- Location: tests\playwright\material-library.spec.ts:91:1

# Error details

```
Test timeout of 300000ms exceeded.
```

# Page snapshot

```yaml
- generic [ref=e2]:
  - generic [ref=e14]:
    - region "View" [ref=e21]:
      - tabpanel "View" [ref=e22]:
        - generic [ref=e24]:
          - generic "Scene render" [ref=e26]
          - group "Object selection":
            - button "Select object" [active] [pressed] [ref=e27] [cursor=pointer]
            - button "Scene graph" [ref=e30] [cursor=pointer]:
              - generic [aria-hidden] [ref=e34]: Scene graph
            - button "Selected material graph" [disabled] [ref=e35]
          - button "Actual size (1:1)" [ref=e41] [cursor=pointer]
          - group "Interactive render" [ref=e43]:
            - status [ref=e44]: "Interactive render: raster"
            - button "Render settings" [ref=e45] [cursor=pointer]:
              - generic [aria-hidden] [ref=e51]: Settings
            - button "Pause interactive accumulation" [disabled] [ref=e52] [cursor=pointer]:
              - generic [aria-hidden] [ref=e55]: Pause
            - button "Stop interactive accumulation; restarting begins from zero" [disabled] [ref=e56] [cursor=pointer]:
              - generic [aria-hidden] [ref=e59]: Stop
            - button "Clear accumulation and restart" [disabled] [ref=e60] [cursor=pointer]:
              - generic [aria-hidden] [ref=e63]: Restart
          - generic "Viewer messages"
    - status [ref=e64]: View maximized
    - alert [ref=e65]
  - generic [ref=e66]:
    - button "Navigation menu" [ref=e67] [cursor=pointer]
    - button "Back to previous panel" [disabled] [ref=e70]
    - button "Tools" [ref=e73] [cursor=pointer]
    - button "Render preview" [ref=e76] [cursor=pointer]
```