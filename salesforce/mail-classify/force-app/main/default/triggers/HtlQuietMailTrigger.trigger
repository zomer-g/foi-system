// court notices about a case's privilege level, in mailboxes the router doesn't handle: saved, classified and closed quietly
trigger HtlQuietMailTrigger on EmailMessage (after insert) {
    HtlQuietMail.apply(Trigger.new);
}
