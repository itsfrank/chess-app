import type { SessionQuiz } from '../../shared/session';
import { Icon } from './Icon';

function formatQuizMove(baseFen: string, index: number, san: string): string {
  const parts = baseFen.split(' ');
  const startsBlack = parts[1] === 'b';
  const startMove = Number(parts[5]) || 1;
  const isWhite = startsBlack ? index % 2 === 1 : index % 2 === 0;
  const moveNumber = startMove + Math.floor((index + (startsBlack ? 1 : 0)) / 2);
  if (isWhite) return `${moveNumber}. ${san}`;
  if (index === 0) return `${moveNumber}… ${san}`;
  return san;
}

/**
 * Interactive Fog-of-War Quiz Card anchored at the top of the session sidebar while an active,
 * solved, or revealed challenge is open. Supports multi-move lines, progressive hints, tailored
 * wrong-move feedback, and 1-click "Ask coach" escalation on unexpected candidate moves.
 */
export function QuizCard({
  quiz,
  isViewingQuiz,
  quizViewStep,
  onJumpToQuiz,
  onSelectQuizStep,
  onHint,
  onReveal,
  onReset,
  onDismiss,
  onAskCoachAboutMove,
}: {
  quiz: SessionQuiz;
  isViewingQuiz: boolean;
  quizViewStep: number;
  onJumpToQuiz: () => void;
  onSelectQuizStep: (step: number) => void;
  onHint: () => void;
  onReveal: () => void;
  onReset: () => void;
  onDismiss: () => void;
  onAskCoachAboutMove: (san: string) => void;
}) {
  const isActive = quiz.status === 'active';
  const isSolved = quiz.status === 'solved';
  const isRevealed = quiz.status === 'revealed';
  const totalSteps = quiz.steps.length;
  const sideLabel = quiz.side === 'white' ? 'White' : 'Black';

  const latestAttempt = [...quiz.attempts]
    .reverse()
    .find(
      attempt =>
        attempt.step === quiz.step &&
        (attempt.verdict === 'wrong' || attempt.verdict === 'unexpected'),
    );
  const latestSolvedAttempt = [...quiz.attempts]
    .reverse()
    .find(attempt => attempt.verdict === 'correct' || attempt.verdict === 'good');

  const revealedHints = quiz.hints.slice(0, quiz.hintsRevealed);
  const canHint = isActive && quiz.hintsRevealed < quiz.hints.length;
  const shownLine = isActive ? quiz.playedMoves : quiz.solutionMoves;

  return (
    <section
      className={`quiz-card is-${quiz.status}`}
      aria-label={isSolved ? 'Quiz solved' : isRevealed ? 'Quiz solution' : 'Active quiz challenge'}
    >
      <div className="quiz-card-head">
        <div className="quiz-card-badges">
          <span className={`quiz-status-pill is-${quiz.status}`}>
            <Icon name={isSolved ? 'check' : 'target'} size={12} />
            <span>
              {isSolved ? 'Solved' : isRevealed ? 'Solution' : `Quiz · ${sideLabel} to play`}
            </span>
          </span>
          {totalSteps > 1 && isActive && (
            <span className="quiz-step-pill">
              Move {Math.min(quiz.step + 1, totalSteps)} / {totalSteps}
            </span>
          )}
          {isActive && quiz.fogOfWar && (
            <span className="quiz-fog-pill" title="Eval bar, move badges, and engine are hidden">
              <Icon name="eyeOff" size={11} />
              Fog
            </span>
          )}
        </div>
        <button
          type="button"
          className="quiz-close-btn"
          aria-label="Exit quiz"
          title="Exit quiz"
          onClick={onDismiss}
        >
          ✕
        </button>
      </div>

      <p className="quiz-prompt">{quiz.prompt}</p>

      {!isViewingQuiz && (
        <div className="quiz-offboard-row">
          <span>Board is viewing another position ({quiz.baseLabel})</span>
          <button type="button" className="quiz-jump-btn" onClick={onJumpToQuiz}>
            <Icon name="undo" size={11} />
            Back to quiz
          </button>
        </div>
      )}

      {revealedHints.length > 0 && (
        <div className="quiz-hints">
          {revealedHints.map((hint, idx) => (
            <div className="quiz-hint-item" key={idx}>
              <strong>Hint {idx + 1}:</strong> {hint}
            </div>
          ))}
        </div>
      )}

      {isActive && latestAttempt && (
        <div
          className={`quiz-feedback is-${latestAttempt.verdict}`}
          role="status"
          aria-live="polite"
        >
          <div className="quiz-feedback-copy">
            <strong>{latestAttempt.san}</strong>
            <span>
              {latestAttempt.feedback
                ? ` — ${latestAttempt.feedback}`
                : ' is not the expected move — try another idea.'}
            </span>
          </div>
          {latestAttempt.verdict === 'unexpected' && (
            <button
              type="button"
              className="quiz-ask-btn"
              onClick={() => onAskCoachAboutMove(latestAttempt.san)}
            >
              Ask coach about {latestAttempt.san}
            </button>
          )}
        </div>
      )}

      {isActive && !latestAttempt && quiz.step > 0 && latestSolvedAttempt && (
        <div className="quiz-feedback is-good" role="status" aria-live="polite">
          <strong>{latestSolvedAttempt.san}</strong>
          <span>
            {latestSolvedAttempt.feedback
              ? ` — ${latestSolvedAttempt.feedback} Keep going!`
              : ' — Nice! Find the follow-up.'}
          </span>
        </div>
      )}

      {(isSolved || isRevealed) && (
        <div className={`quiz-outcome is-${quiz.status}`}>
          {quiz.solutionNote && <p className="quiz-solution-note">{quiz.solutionNote}</p>}
          {shownLine.length > 0 && (
            <div className="quiz-solution-moves" role="group" aria-label="Solution moves">
              <button
                type="button"
                aria-current={isViewingQuiz && quizViewStep === 0 ? 'step' : undefined}
                onClick={() => onSelectQuizStep(0)}
              >
                Start
              </button>
              {shownLine.map((san, idx) => {
                const step = idx + 1;
                return (
                  <button
                    key={idx}
                    type="button"
                    aria-current={isViewingQuiz && quizViewStep === step ? 'step' : undefined}
                    onClick={() => onSelectQuizStep(step)}
                  >
                    {formatQuizMove(quiz.baseFen, idx, san)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="quiz-actions">
        {isActive ? (
          <>
            {canHint && (
              <button type="button" onClick={onHint}>
                Hint ({quiz.hintsRevealed}/{quiz.hints.length})
              </button>
            )}
            <button type="button" onClick={onReveal}>
              Reveal solution
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onReset}>
              Try again
            </button>
            <button type="button" className="quiz-done-btn" onClick={onDismiss}>
              Done
            </button>
          </>
        )}
      </div>
    </section>
  );
}
