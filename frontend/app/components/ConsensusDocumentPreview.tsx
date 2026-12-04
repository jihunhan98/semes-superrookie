"use client";
import ReviewIcon from "./ReviewIcon";
import styles from "./ConsensusDocumentPreview.module.css";

export default function ConsensusDocumentPreview({
  content,
  expanded,
  onToggle,
  disabled = false,
}: {
  content: string;
  expanded: boolean;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <section className={`${styles.preview} ${expanded ? styles.expanded : ""}`} data-consensus-preview>
      <header>
        <div>
          <ReviewIcon name="file" size={18} />
          <h2>합의할 최종 본문</h2>
        </div>
        <button
          type="button"
          className={styles.expand}
          disabled={disabled}
          onClick={onToggle}
          aria-expanded={expanded}
        >
          {expanded ? "합의 입력으로 돌아가기" : "본문 크게 보기"}
        </button>
      </header>
      <div className={styles.body} role="document" aria-label="합의할 최종 본문" tabIndex={0}>
        {content}
      </div>
      <footer>
        <ReviewIcon name="info" size={13} />
        <span>
          {expanded
            ? "본문 전체를 넓게 펼쳤습니다. 확인 후 합의 입력으로 돌아가세요."
            : "본문을 스크롤해 읽거나 크게 보기로 전체 너비에서 확인하세요."}
        </span>
      </footer>
    </section>
  );
}
