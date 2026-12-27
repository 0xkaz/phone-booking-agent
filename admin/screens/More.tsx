import type { ScreenProps } from "../App";

export function More(_: ScreenProps) {
  return (
    <>
      <h1>その他</h1>
      <ul className="rows menu">
        <li>
          <a href="#questions">
            <strong>質問と答え</strong>
            <span className="quiet">AI が答えられることを足します</span>
          </a>
        </li>
        <li>
          <a href="#usage">
            <strong>利用ログ</strong>
            <span className="quiet">だれが、いつ、どのくらい通話したか</span>
          </a>
        </li>
        <li>
          <a href="#settings">
            <strong>設定</strong>
            <span className="quiet">営業時間、担当者、メニュー、カレンダー、通知</span>
          </a>
        </li>
      </ul>
    </>
  );
}
