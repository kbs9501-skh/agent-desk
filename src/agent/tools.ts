export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "작업 폴더 안의 UTF-8 텍스트 파일을 읽습니다. 작업 폴더 밖은 사용자 승인이 필요합니다.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "작업 폴더 기준 상대 경로 또는 절대 경로" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "파일을 씁니다. 실행 전에 사용자 확인을 받습니다.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "쓸 파일 경로" },
          content: { type: "string", description: "파일 전체 내용" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "폴더의 바로 아래 항목을 나열합니다. 작업 폴더 밖은 사용자 승인이 필요합니다.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "폴더 경로. 작업 폴더 루트는 ." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "PowerShell 명령을 실행합니다. 실행 전에 사용자 확인을 받습니다.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "PowerShell이 실행할 정확한 명령" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
] as const;
