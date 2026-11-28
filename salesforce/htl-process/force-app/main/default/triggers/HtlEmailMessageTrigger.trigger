trigger HtlEmailMessageTrigger on EmailMessage (after insert) {
    HtlEmailRouter.route(Trigger.new);
}
