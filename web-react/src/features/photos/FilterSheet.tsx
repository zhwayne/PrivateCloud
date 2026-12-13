import { useEffect, useState } from "react";
import { Button, DatePicker, Select, SideSheet, Switch } from "@douyinfe/semi-ui";
import type { PhotoUsage } from "@/api/types";
import styles from "./FilterSheet.module.css";

export type PhotoFilters = {
  kind?: string;
  source?: string;
  favorite?: boolean;
  archived?: boolean;
  from?: string;
  until?: string;
};

type Props = {
  visible: boolean;
  value: PhotoFilters;
  usage: PhotoUsage[];
  allowArchived: boolean;
  onClose: () => void;
  onApply: (filters: PhotoFilters) => void;
};

const KINDS = [
  { value: "", label: "全部类型" },
  { value: "photo", label: "照片" },
  { value: "video", label: "视频" },
  { value: "live", label: "实况照片" },
  { value: "raw", label: "RAW" },
];

const iso = (date: Date) => new Date(date).toISOString();

export function FilterSheet({
  visible,
  value,
  usage,
  allowArchived,
  onClose,
  onApply,
}: Props) {
  const [draft, setDraft] = useState<PhotoFilters>(value);
  const [range, setRange] = useState<Date[]>([]);

  useEffect(() => {
    if (!visible) return;
    setDraft(value);
    setRange(
      value.from && value.until ? [new Date(value.from), new Date(value.until)] : [],
    );
  }, [visible, value]);

  const parents = Array.from(
    new Map(
      usage
        .filter((row) => row.source.startsWith("cloud:"))
        .map((row) => [row.source, row]),
    ).values(),
  );
  const sources = Array.from(
    new Map(
      usage
        .filter((row) => !row.source.startsWith("cloud:"))
        .map((row) => [row.source.split(":")[0] ?? row.source, row]),
    ).values(),
  );

  return (
    <SideSheet
      visible={visible}
      onCancel={onClose}
      width={360}
      title="筛选照片"
      footer={
        <div className={styles.footer}>
          <Button
            onClick={() => {
              setDraft({});
              setRange([]);
            }}
          >
            重置
          </Button>
          <Button
            theme="solid"
            type="primary"
            onClick={() =>
              onApply({
                ...draft,
                from: range[0] ? iso(range[0]) : undefined,
                until: range[1] ? iso(range[1]) : undefined,
              })
            }
          >
            应用
          </Button>
        </div>
      }
    >
      <div className={styles.form}>
        <label className={styles.field}>
          <span className={styles.label}>类型</span>
          <Select
            value={draft.kind ?? ""}
            onChange={(next) =>
              setDraft({ ...draft, kind: (next as string) || undefined })
            }
            style={{ width: "100%" }}
          >
            {KINDS.map((kind) => (
              <Select.Option key={kind.value || "all"} value={kind.value}>
                {kind.label}
              </Select.Option>
            ))}
          </Select>
        </label>

        <label className={styles.field}>
          <span className={styles.label}>拍摄时间</span>
          <DatePicker
            type="dateRange"
            value={range}
            onChange={(dates) =>
              setRange(Array.isArray(dates) ? (dates as Date[]) : [])
            }
            style={{ width: "100%" }}
            placeholder={["开始日期", "结束日期"]}
          />
        </label>

        {parents.length > 0 || sources.length > 0 ? (
          <label className={styles.field}>
            <span className={styles.label}>来源</span>
            <Select
              value={draft.source ?? ""}
              onChange={(next) =>
                setDraft({ ...draft, source: (next as string) || undefined })
              }
              style={{ width: "100%" }}
              placeholder="全部来源"
            >
              <Select.Option value="">全部来源</Select.Option>
              {[...parents, ...sources].map((row) => (
                <Select.Option key={row.source} value={row.source}>
                  {row.label ?? row.source}（{row.assets} 项）
                </Select.Option>
              ))}
            </Select>
          </label>
        ) : null}

        <label className={styles.switchRow}>
          <span>
            <span className={styles.switchTitle}>只看收藏</span>
            <span className={styles.switchHint}>只显示标记为收藏的照片</span>
          </span>
          <Switch
            checked={Boolean(draft.favorite)}
            onChange={(checked) =>
              setDraft({ ...draft, favorite: checked || undefined })
            }
          />
        </label>

        {allowArchived ? (
          <label className={styles.switchRow}>
            <span>
              <span className={styles.switchTitle}>包含归档</span>
              <span className={styles.switchHint}>归档照片不出现在默认时间轴</span>
            </span>
            <Switch
              checked={Boolean(draft.archived)}
              onChange={(checked) =>
                setDraft({ ...draft, archived: checked || undefined })
              }
            />
          </label>
        ) : null}
      </div>
    </SideSheet>
  );
}
