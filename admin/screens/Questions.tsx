import type { ScreenProps } from "../App";
import { SaveBar, useDraft } from "../draft";

export function Questions(props: ScreenProps) {
  const draft = useDraft(props);
  const { questions } = draft.value;
  const change = (index: number, part: Partial<(typeof questions)[number]>) =>
    draft.set({ questions: questions.map((q, i) => (i === index ? { ...q, ...part } : q)) });

  return (
    <>
      <h1>質問と答え</h1>
      <p className="quiet">
        AI は、ここに書いたことだけを答えます。書いていないことを聞かれたら、折り返しに残します。営業時間とメニューは「設定」の内容から答えます。
      </p>
      <ul className="rows">
        {questions.map((q, i) => (
          <li key={i} className="question">
            <label className="field">
              <span>質問</span>
              <input value={q.question} onChange={(e) => change(i, { question: e.target.value })} />
            </label>
            <label className="field">
              <span>答え</span>
              <textarea rows={2} value={q.answer} onChange={(e) => change(i, { answer: e.target.value })} />
            </label>
            <button
              type="button"
              className="link danger"
              onClick={() => draft.set({ questions: questions.filter((_, j) => j !== i) })}
            >
              削除
            </button>
          </li>
        ))}
      </ul>
      {questions.length === 0 && <p className="empty">まだありません。駐車場、支払い方法、料金などを足してください。</p>}
      <button type="button" onClick={() => draft.set({ questions: [...questions, { question: "", answer: "" }] })}>
        質問を足す
      </button>
      <SaveBar draft={draft} />
    </>
  );
}
