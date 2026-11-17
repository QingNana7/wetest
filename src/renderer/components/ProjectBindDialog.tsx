import React, { useState } from "react";
import { FolderOpen, X } from "lucide-react";
import type { ProjectProfile } from "../../shared/ipc-types.js";

interface ProjectBindDialogProps {
  initialProject?: ProjectProfile;
  onClose: () => void;
  onSave: (input: {
    id?: string;
    name: string;
    rootDir: string;
    frontendUrl: string;
    apiBaseUrl: string;
  }) => Promise<void>;
}

export const ProjectBindDialog: React.FC<ProjectBindDialogProps> = ({
  initialProject,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState(initialProject?.name ?? "");
  const [rootDir, setRootDir] = useState(initialProject?.rootDir ?? "");
  const [frontendUrl, setFrontendUrl] = useState(initialProject?.frontendUrl ?? "");
  const [apiBaseUrl, setApiBaseUrl] = useState(initialProject?.apiBaseUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handlePickDir = async () => {
    const picked = await window.qaDesktop.pickDirectory();
    if (picked) {
      setRootDir(picked);
      if (!name.trim()) {
        const parts = picked.replace(/\\/g, "/").split("/").filter(Boolean);
        setName(parts[parts.length - 1] ?? "target-project");
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rootDir.trim()) {
      setErr("请选择或输入被测项目根目录");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      await onSave({
        id: initialProject?.id,
        name: name.trim() || "target-project",
        rootDir: rootDir.trim(),
        frontendUrl: frontendUrl.trim(),
        apiBaseUrl: apiBaseUrl.trim(),
      });
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog-card" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-header">
          <span>{initialProject ? "编辑被测项目配置" : "绑定外部被测项目（100% 只读保护）"}</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={15} />
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="dialog-body">
            <div className="form-field">
              <label className="form-label">被测项目根目录（含需求/接口文档与业务源码）*</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  className="form-input"
                  style={{ flex: 1 }}
                  placeholder="例如 D:\Projects\my-app 或 /Users/.../my-app"
                  value={rootDir}
                  onChange={(e) => setRootDir(e.target.value)}
                />
                <button type="button" className="btn-secondary" onClick={handlePickDir}>
                  <FolderOpen size={13.5} /> 浏览选择…
                </button>
              </div>
              <span className="form-hint">
                护栏承诺：测试模型对该目录 100% 只读，且物理拉黑 .env / *.pem / *secret* 密钥文件。
              </span>
            </div>

            <div className="form-field">
              <label className="form-label">项目显示名称</label>
              <input
                className="form-input"
                placeholder="自动取文件夹名称，可自定义"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <div className="form-field">
                <label className="form-label">前端页面 URL（可选，纯后端留空）</label>
                <input
                  className="form-input"
                  placeholder="例如 http://127.0.0.1:3000"
                  value={frontendUrl}
                  onChange={(e) => setFrontendUrl(e.target.value)}
                />
              </div>

              <div className="form-field">
                <label className="form-label">后端 API URL（可选，纯前端留空）</label>
                <input
                  className="form-input"
                  placeholder="例如 http://127.0.0.1:3000/api"
                  value={apiBaseUrl}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                />
              </div>
            </div>

            {err && <div className="turn-error-banner">⚠️ {err}</div>}
          </div>

          <div className="dialog-footer">
            <button type="button" className="btn-secondary" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? "保存中…" : "确认绑定项目"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
