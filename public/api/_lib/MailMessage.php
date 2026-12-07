<?php
declare(strict_types=1);

namespace Evh;

final class MailMessage
{
    /**
     * @param list<string> $to
     * @param list<string> $cc
     * @param list<string> $bcc
     * @param list<array{path: string, name: string}> $attachments
     * @param ?string $from expéditeur propre à ce message (sinon MAIL_FROM)
     * @param ?string $fromName nom de l'expéditeur propre à ce message (sinon MAIL_FROM_NAME)
     * @param array<string, string> $headers en-têtes ajoutés (ex. List-Unsubscribe)
     */
    public function __construct(
        public readonly array $to,
        public readonly string $subject,
        public readonly string $html,
        public readonly string $text,
        public readonly array $cc = [],
        public readonly ?string $replyTo = null,
        public readonly array $attachments = [],
        public readonly array $bcc = [],
        public readonly ?string $from = null,
        public readonly ?string $fromName = null,
        public readonly array $headers = [],
    ) {
    }
}
