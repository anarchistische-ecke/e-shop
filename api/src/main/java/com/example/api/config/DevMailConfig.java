package com.example.api.config;

import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.type.AnnotatedTypeMetadata;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.util.StringUtils;

@Configuration
@Profile("dev")
public class DevMailConfig {

    @Bean
    @ConditionalOnMissingBean(JavaMailSender.class)
    @Conditional(NoMailHostConfigured.class)
    public JavaMailSender javaMailSender() {
        return new JavaMailSenderImpl();
    }

    static class NoMailHostConfigured implements Condition {
        @Override
        public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
            return !StringUtils.hasText(context.getEnvironment().getProperty("spring.mail.host"))
                    && !StringUtils.hasText(context.getEnvironment().getProperty("spring.mail.jndi-name"));
        }
    }
}
