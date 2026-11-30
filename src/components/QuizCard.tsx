import { useState } from 'react';
import type { SessionQuiz, SessionQuizAttempt, SessionQuizSet } from '../../shared/session';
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
 * solved, or revealed challenge (or multi-quiz set) is open. Supports multi-move lines,
 * progressive hints, tailored wrong-move feedback, 1-click "Ask coach" escalation on unexpected
 * candidate moves, multi-quiz deck navigation, and batched "Send results" handoff to the coach.
 */
export function QuizCard({
  quiz,
  quizSet,
  activeGoodAttempt,
  isViewingQuiz,
  quizViewStep,
  coachName,
  hasWebhook,
  sendingResults,
  onUndoGoodAttempt,
  onJumpToQuiz,
  onSelectQuizStep,
  onNextQuiz,
  onSelectQuiz,
  onSendResults,
  onHint,
  onReveal,
  onReset,
  onDismiss,
  onAskCoachAboutMove,
  fromStart,
  canFromStart,
  onToggleFromStart,
}: {
  quiz: SessionQuiz;
  quizSet: SessionQuizSet | null;
  activeGoodAttempt: SessionQuizAttempt | null;
  isViewingQuiz: boolean;
  quizViewStep: number;
  coachName: string;
  hasWebhook: boolean;
  sendingResults: boolean;
  onUndoGoodAttempt: () => void;
  onJumpToQuiz: () => void;
  onSelectQuizStep: (step: number) => void;
  onNextQuiz: () => void;
  onSelectQuiz: (index: number) => void;
  onSendResults: () => void;
  onHint: () => void;
  onReveal: () => void;
  onReset: () => void;
  onDismiss: () => void;
  onAskCoachAboutMove: (san: string) => void;
  /** "From move 1" mode is on for the set. */
  fromStart: boolean;
  /** The current quiz has an opening line to replay, so the toggle can turn on. */
  canFromStart: boolean;
  onToggleFromStart: (enabled: boolean) => void;
}) {
  const [collapsedForId, setCollapsedForId] = useState<string | null>(null);
  const deckKey = quizSet?.id ?? quiz.id;
  const collapsed = collapsedForId === deckKey;
  const toggleCollapsed = () => setCollapsedForId(prev => (prev === deckKey ? null : deckKey));

  const isActive = quiz.status === 'active';
  const isSolved = quiz.status === 'solved';
  const isRevealed = quiz.status === 'revealed';
  const totalSteps = quiz.steps.length;
  const sideLabel = quiz.side === 'white' ? 'White' : 'Black';

  const items = quizSet?.items ?? [quiz];
  const totalQuizzes = items.length;
  const currentIndex = quizSet?.current ?? 0;
  const solvedCount = items.filter(item => item.status === 'solved').length;
  const revealedCount = items.filter(item => item.status === 'revealed').length;
  const remainingCount = items.filter(item => item.status === 'active').length;
  const allDone = remainingCount === 0;

  const latestStepAttempt = [...quiz.attempts]
    .reverse()
    .find(attempt => attempt.step === quiz.step);
  const latestWrongAttempt =
    latestStepAttempt &&
    (latestStepAttempt.verdict === 'wrong' || latestStepAttempt.verdict === 'unexpected')
      ? latestStepAttempt
      : undefined;
  const latestSolvedAttempt = [...quiz.attempts]
    .reverse()
    .find(attempt => attempt.verdict === 'correct');

  const hasPerStepHints = quiz.steps.some(step => (step.hints?.length ?? 0) > 0);
  const currentStep = isActive ? quiz.steps[quiz.step] : undefined;
  const activeHints = hasPerStepHints ? (currentStep?.hints ?? []) : quiz.hints;
  const activeHintsRevealed = hasPerStepHints
    ? Math.min(activeHints.length, currentStep?.hintsRevealed ?? 0)
    : Math.min(activeHints.length, quiz.hintsRevealed);
  const revealedHints =
    isActive || !hasPerStepHints ? activeHints.slice(0, activeHintsRevealed) : [];
  const canHint = isActive && activeHintsRevealed < activeHints.length;
  const shownLine =
    isRevealed || (isSolved && quiz.playedMoves.length === 0)
      ? quiz.solutionMoves
      : quiz.playedMoves;

  const cardControls = (
    <div className="quiz-card-controls">
      <button
        type="button"
        className="quiz-collapse-btn"
        aria-expanded={!collapsed}
        aria-label={collapsed ? 'Expand quiz' : 'Collapse quiz'}
        title={collapsed ? 'Expand quiz' : 'Collapse quiz'}
        onClick={toggleCollapsed}
      >
        <Icon
          name="chevronDown"
          size={14}
          style={{
            transform: collapsed ? undefined : 'rotate(180deg)',
            transition: 'transform 0.16s ease',
          }}
        />
      </button>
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
  );

  return (
    <section
      className={`quiz-card is-${quiz.status}${collapsed ? ' is-collapsed' : ''}`}
      aria-label={isSolved ? 'Quiz solved' : isRevealed ? 'Quiz solution' : 'Active quiz challenge'}
    >
      {!collapsed && totalQuizzes > 1 && (
        <div className="quiz-deck-bar">
          <div className="quiz-deck-meta">
            <span className="quiz-deck-count">
              Quiz {currentIndex + 1} / {totalQuizzes}
            </span>
            {quizSet?.title && <span className="quiz-deck-title">{quizSet.title}</span>}
          </div>
          <div className="quiz-deck-dots" role="tablist" aria-label="Quizzes in set">
            {items.map((item, idx) => {
              const isCurrent = idx === currentIndex;
              const statusLabel =
                item.status === 'solved'
                  ? 'Solved'
                  : item.status === 'revealed'
                    ? 'Revealed'
                    : 'In progress';
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  className={`quiz-deck-dot is-${item.status}${isCurrent ? ' is-current' : ''}`}
                  title={`Quiz ${idx + 1} · ${statusLabel}`}
                  onClick={() => onSelectQuiz(idx)}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="quiz-card-head">
        <div className="quiz-card-badges">
          {collapsed && totalQuizzes > 1 && (
            <span className="quiz-step-pill">
              Quiz {currentIndex + 1} / {totalQuizzes}
            </span>
          )}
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
          {!collapsed && (fromStart || canFromStart) && (
            <button
              type="button"
              role="switch"
              aria-checked={fromStart}
              className={`quiz-from-start-toggle${fromStart ? ' is-on' : ''}`}
              title={
                fromStart
                  ? 'Playing from move 1 · click to start at the quiz position'
                  : 'Replay the opening from move 1 before the quiz position (restarts unfinished quizzes)'
              }
              onClick={() => onToggleFromStart(!fromStart)}
            >
              <i aria-hidden="true" />
              From move 1
            </button>
          )}
          {isActive && quiz.fogOfWar && (
            <span className="quiz-fog-pill" title="Eval bar, move badges, and engine are hidden">
              <Icon name="eyeOff" size={11} />
              Fog
            </span>
          )}
        </div>
        {collapsed && cardControls}
      </div>

      {!collapsed && (
        <>
          <p className="quiz-prompt">{quiz.prompt}</p>

          {!isViewingQuiz && (
            <div className="quiz-offboard-row">
              <span>
                {isActive
                  ? `Board is viewing another position (${quiz.baseLabel})`
                  : `Exploring board · return to ${quiz.baseLabel}`}
              </span>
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
                  <strong>{activeHints.length > 1 ? `Hint ${idx + 1}:` : 'Hint:'}</strong> {hint}
                </div>
              ))}
            </div>
          )}

          {isActive && activeGoodAttempt && (
            <div className="quiz-feedback is-good" role="status" aria-live="polite">
              <div className="quiz-feedback-copy">
                <strong>{activeGoodAttempt.san}</strong>
                <span>
                  {activeGoodAttempt.feedback
                    ? ` — ${activeGoodAttempt.feedback}`
                    : ' is a playable move, but there is an even stronger move — try again!'}
                </span>
              </div>
              <button type="button" className="quiz-retry-move-btn" onClick={onUndoGoodAttempt}>
                <Icon name="undo" size={11} />
                Try another move
              </button>
            </div>
          )}

          {isActive && !activeGoodAttempt && latestWrongAttempt && (
            <div
              className={`quiz-feedback is-${latestWrongAttempt.verdict}`}
              role="status"
              aria-live="polite"
            >
              <div className="quiz-feedback-copy">
                <strong>{latestWrongAttempt.san}</strong>
                <span>
                  {latestWrongAttempt.feedback
                    ? ` — ${latestWrongAttempt.feedback}`
                    : ' is not the expected move — try another idea.'}
                </span>
              </div>
              {latestWrongAttempt.verdict === 'unexpected' && (
                <button
                  type="button"
                  className="quiz-ask-btn"
                  onClick={() => onAskCoachAboutMove(latestWrongAttempt.san)}
                >
                  Ask coach about {latestWrongAttempt.san}
                </button>
              )}
            </div>
          )}

          {isActive &&
            !activeGoodAttempt &&
            !latestWrongAttempt &&
            quiz.step > 0 &&
            latestSolvedAttempt && (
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
              {isSolved && latestSolvedAttempt?.feedback && (
                <div className="quiz-feedback is-good" role="status" aria-live="polite">
                  <div className="quiz-feedback-copy">
                    <strong>{latestSolvedAttempt.san}</strong>
                    <span> — {latestSolvedAttempt.feedback}</span>
                  </div>
                </div>
              )}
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
              {totalQuizzes > 1 && allDone && (
                <div className="quiz-set-summary" role="status">
                  {revealedCount === 0
                    ? `Set complete · all ${solvedCount} solved`
                    : `Set complete · ${solvedCount}/${totalQuizzes} solved · ${revealedCount} revealed`}
                </div>
              )}
            </div>
          )}

          <div className="quiz-actions">
            {isActive ? (
              <>
                {canHint && (
                  <button type="button" onClick={onHint}>
                    {activeHints.length > 1
                      ? `Hint (${activeHintsRevealed}/${activeHints.length})`
                      : 'Hint'}
                  </button>
                )}
                <button type="button" onClick={onReveal}>
                  Reveal solution
                </button>
              </>
            ) : !allDone ? (
              <>
                <button type="button" className="quiz-done-btn" onClick={onNextQuiz}>
                  Next quiz →
                </button>
                <button type="button" onClick={onReset}>
                  Try again
                </button>
                <button type="button" onClick={onDismiss}>
                  Exit quiz
                </button>
              </>
            ) : hasWebhook ? (
              <>
                <button
                  type="button"
                  className="quiz-done-btn"
                  disabled={sendingResults}
                  onClick={onSendResults}
                >
                  {sendingResults
                    ? `Sending to ${coachName}…`
                    : totalQuizzes > 1
                      ? `Send results to ${coachName}`
                      : `Send result to ${coachName}`}
                </button>
                <button type="button" onClick={onReset}>
                  Try again
                </button>
                <button type="button" onClick={onDismiss}>
                  Exit quiz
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
            {cardControls}
          </div>
        </>
      )}
    </section>
  );
}
