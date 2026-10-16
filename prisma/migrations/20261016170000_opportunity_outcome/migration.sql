-- Cierre del proceso (modo empleo): resultado, etapa alcanzada, feedback y lección.
ALTER TABLE "Opportunity" ADD COLUMN     "outcomeAt" TIMESTAMP(3),
ADD COLUMN     "outcomeFeedback" TEXT,
ADD COLUMN     "outcomeLesson" TEXT,
ADD COLUMN     "outcomeReached" TEXT,
ADD COLUMN     "outcomeResult" TEXT;
